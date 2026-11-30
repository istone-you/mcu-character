// microCMS のデータを index.html に埋め込んで dist/index.html を作る。
// 使い方: node scripts/build.mjs（キーは環境変数か .env の MICROCMS_API_KEY）
import fs from "node:fs";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

const DOMAIN = process.env.MICROCMS_SERVICE_DOMAIN || "marvel";
const KEY = process.env.MICROCMS_API_KEY;
if (!KEY) throw new Error("MICROCMS_API_KEY is not set");

const getAll = async endpoint => {
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const res = await fetch(`https://${DOMAIN}.microcms.io/api/v1/${endpoint}?limit=100&offset=${offset}`, {
      headers: { "X-MICROCMS-API-KEY": KEY },
    });
    if (!res.ok) throw new Error(`${endpoint}: ${res.status} ${await res.text()}`);
    const page = await res.json();
    items.push(...page.contents);
    if (items.length >= page.totalCount) return items;
  }
};

const one = v => (Array.isArray(v) ? v[0] : v);
const day = iso => iso.slice(0, 10);
const byDate = (a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title);

// ページでは「タイトル (公開年)」で作品を見分ける
const works = (await getAll("works")).map(w => ({
  id: w.id,
  title: `${w.title} (${day(w.date).slice(0, 4)})`,
  kind: one(w.kind),                              // 映画 / ドラマ / スペシャル
  series: w.series?.id || "",                     // 区切り（sections API）
  date: day(w.date),
  img: w.poster ? `${w.poster.url}?w=360&h=540&fit=crop` : "",
  story: w.story || "",
  watched: w.watched !== false,
  inList: w.inList !== false,
  postCredits: w.postCredits || "",
  // アース（earths API）。1件目が舞台で、時系列順の分け方に使う。2件目以降は補足
  earth: w.earths?.[0]?.earth?.id || "",
  earthList: (w.earths || []).map(e => ({ name: e.earth?.name || "", note: e.note || "" })),
  era: w.era || "",                               // 作中の年代（例: 2018〜2023）
  appearances: (w.appearances || []).map(a => ({ id: a.character.id, event: a.event || "" })),  // 出演（クレジット順）
  villains: (w.villains || []).map(c => c.id),
}));
works.forEach(w => (w.cast = w.appearances.map(a => a.id)));
// 年代の並べ替え用の数値（「2018〜2023」なら2018）。
// 「時間の外（TVA）」のように年がない作品は、同じアースで直前に公開された作品と同じ年代として扱う
const yearOf = era => { const m = era.match(/\d{4}/); return m ? +m[0] : null; };
works.slice().sort(byDate).forEach((w, i, all) => {
  const prev = all.slice(0, i).reverse().find(p => p.earth === w.earth && yearOf(p.era) != null);
  w.eraKey = yearOf(w.era) ?? (prev ? yearOf(prev.era) : 9999);
});
const eraKey = w => w.eraKey;
const workById = Object.fromEntries(works.map(w => [w.id, w]));
// キャラの登場作品・ヴィランの作品は、作品側のキャスト・ヴィランから逆算する
const appearances = id => works.filter(w => w.cast.includes(id)).sort(byDate);
const titlesOf = (list, kind) => list.filter(w => (kind === "film") === (w.kind === "映画")).map(w => w.title);

const characters = (await getAll("characters"))
  .map(c => {
    const debut = workById[c.debut.id];
    const entry = {
      id: c.id,
      jp: c.name,
      en: c.nameEn || "",
      actor: c.actor || "",
      debut: debut.title,
      note: c.note || "",
      img: c.image ? `${c.image.url}?h=640` : "",
      date: debut.date,
      films: titlesOf(appearances(c.id), "film"),
      series: titlesOf(appearances(c.id), "series"),
      sortOrder: c.sortOrder ?? 9999,
      // 経歴：視聴済みの作品での出来事 [作品, 出来事, アース]。
      // アースごとにまとめ（初登場したアースが先、ほかは出てきた順）、その中は作中の年代順（同じ年代なら公開順）
      hist: (() => {
        const list = appearances(c.id).filter(w => w.watched && w.appearances.find(a => a.id === c.id).event);
        const earths = [...new Set(list.map(w => w.earth))];
        return list
          .sort((a, b) => earths.indexOf(a.earth) - earths.indexOf(b.earth) || eraKey(a) - eraKey(b) || byDate(a, b))
          .map(w => [w.title, w.appearances.find(a => a.id === c.id).event, w.earth]);
      })(),
    };
    const villain = works.filter(w => w.villains.includes(c.id)).sort(byDate).map(w => w.title);
    if (villain.length) entry.villain = villain;
    return entry;
  })
  .sort((a, b) => a.date.localeCompare(b.date) || a.sortOrder - b.sortOrder);
characters.forEach(c => delete c.sortOrder);

// 映画・ドラマ一覧に出すのは inList の作品だけ
const listed = works.filter(w => w.inList).sort(byDate)
  .map(({ id, inList, villains, appearances, postCredits, ...w }) => ({ ...w, pc: postCredits }));

// アースと区切りの表示名・並び順は microCMS で管理する
const byOrder = (a, b) => a.sortOrder - b.sortOrder;
const earths = (await getAll("earths")).sort(byOrder).map(e => ({ id: e.id, name: e.name }));
const sections = (await getAll("sections")).sort(byOrder).map(e => ({ id: e.id, name: e.name }));
// 一覧にない作品も含めた、作品タイトル → 区切り（キャラの枠が一覧にない作品のとき用）
const workSection = Object.fromEntries(works.map(w => [w.title, w.series]));

let html = fs.readFileSync("index.html", "utf8");
const swap = (re, value) => {
  if (!re.test(html)) throw new Error(`placeholder not found: ${re}`);
  html = html.replace(re, () => value);
};
swap(/^const DATA = .*$/m, `const DATA = ${JSON.stringify(characters)};`);
swap(/^const FILMS = .*$/m, `const FILMS = ${JSON.stringify(listed)};`);
swap(/^const EARTHS = .*$/m, `const EARTHS = ${JSON.stringify(earths)};`);
swap(/^const SECTIONS = .*$/m, `const SECTIONS = ${JSON.stringify(sections)};`);
swap(/^const WORK_SECTION = .*$/m, `const WORK_SECTION = ${JSON.stringify(workSection)};`);

fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/index.html", html);
console.log(`built: ${characters.length} characters, ${listed.length} listed works (${works.length} total)`);
