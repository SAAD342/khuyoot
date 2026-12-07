// قوائم الكلمات، مقسّمة على ملفات في مجلد words/. أضف أو احذف بحرية.
// القاعدة: كلمة وحدة معروفة بس. أي كلمة فيها مسافة أو شرطة سفلية تنشال تلقائيًا.
// المستويات تراكمية: المتوسط = السهل + كلمات المتوسط، والصعب = الكل.
const X1 = require("./words/extra"), X2 = require("./words/extra2"), X3 = require("./words/extra3"), X4 = require("./words/extra4"), X5 = require("./words/extra5"), X6 = require("./words/extra6"), X7 = require("./words/extra7"), X8 = require("./words/extra8"), X9 = require("./words/extra9"), X10 = require("./words/extra10"), X11 = require("./words/extra11");
const EASY = [require("./words/easy"), X1.EASY, X2.EASY, X3.EASY, X4.EASY, X5.EASY, X6.EASY, X7.EASY, X8.EASY, X9.EASY, X10.EASY, X11.EASY];
const MEDIUM = [require("./words/medium"), require("./words/medium2"), X1.MEDIUM, X2.MEDIUM, X3.MEDIUM, X4.MEDIUM, X5.MEDIUM, X6.MEDIUM, X7.MEDIUM, X8.MEDIUM, X9.MEDIUM, X10.MEDIUM, X11.MEDIUM];
const HARD = [require("./words/hard"), X1.HARD, X2.HARD, X3.HARD, X4.HARD, X5.HARD, X6.HARD, X7.HARD, X8.HARD, X9.HARD, X10.HARD, X11.HARD];

// نفس الكلمة بهمزة أو بدونها تنحسب وحدة (أسد = اسد)
const norm = w => w.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
const DROP = require("./words/drop");
const dropW = new Set(DROP.words.split(/\s+/).filter(Boolean).map(norm));
const seen = new Set(), MAX_LEN = 14;
// info: لكل كلمة تصنيفها (c) ومستواها (t) عشان اللوحة تنبني من مجموعات مترابطة
const info = new Map();
const build = (parts, t) => {
  const out = [];
  for (const groups of parts) for (const [c, g] of Object.entries(groups)) {
    if (DROP.cats.includes(c) || (t === "m" && DROP.medCats.includes(c))) continue;
    const cat = c.replace(/_(أكثر|يومية|دارج)$/, "");
    for (let w of g.split(/\s+/)) {
      w = w.trim();
      if (!w || /[\s_]/.test(w) || w.length > MAX_LEN || seen.has(norm(w)) || dropW.has(norm(w))) continue;
      seen.add(norm(w)); out.push(w); info.set(w, { c: t + ":" + cat, t });
    }
  }
  return out;
};
const e = build(EASY, "e"), m = build(MEDIUM, "m"), h = build(HARD, "h");

const LV = {
  1: { n: "سهل", d: "أشياء يومية: أكل وحيوانات وأغراض", w: e },
  2: { n: "متوسط", d: "السهل + شوية دول ومدن ومشاهير وماركات", w: e.concat(m) },
  3: { n: "صعب", d: "كل الكلمات + مشاعر وصفات ومعاني", w: e.concat(m, h) }
};
// عدد الكلمات وبيانات التصنيف (مخفية عن قائمة المستويات)
Object.defineProperty(LV, "counts", { value: { easy: e.length, medium: m.length, hard: h.length } });
Object.defineProperty(LV, "info", { value: info });
module.exports = LV;
