// Region metadata for «بلبل Location» region-majority gameplay.
// Each of the 13 regions needs `base` questions at medium difficulty
// (easy = max(3, round(base*0.6)), hard = round(base*1.5)); the team with
// the majority of correct answers takes the whole region and `bonus`
// points (bonus = base*10). `cities` lists are kept for landmarks/labels
// (names + legacy point values mirrored from index.html REGIONS).
export const REGIONS_META = [
  {"id":"tabuk","name":"تبوك","base":7,"bonus":70,"cities":[{"name":"تبوك","value":30},{"name":"الوجه","value":20},{"name":"ضباء","value":20},{"name":"حقل","value":20},{"name":"تيماء","value":20}]},
  {"id":"jouf","name":"الجوف","base":6,"bonus":60,"cities":[{"name":"سكاكا","value":30},{"name":"دومة الجندل","value":20},{"name":"القريات","value":20},{"name":"طبرجل","value":10}]},
  {"id":"northern","name":"الحدود الشمالية","base":7,"bonus":70,"cities":[{"name":"عرعر","value":30},{"name":"رفحاء","value":20},{"name":"طريف","value":20},{"name":"العويقيلة","value":10}]},
  {"id":"hail","name":"حائل","base":6,"bonus":60,"cities":[{"name":"حائل","value":30},{"name":"بقعاء","value":20},{"name":"الشنان","value":10},{"name":"الغزالة","value":10}]},
  {"id":"madinah","name":"المدينة المنورة","base":7,"bonus":70,"cities":[{"name":"المدينة المنورة","value":40},{"name":"ينبع","value":30},{"name":"العلا","value":30},{"name":"خيبر","value":20},{"name":"بدر","value":20}]},
  {"id":"qassim","name":"القصيم","base":5,"bonus":50,"cities":[{"name":"بريدة","value":30},{"name":"عنيزة","value":30},{"name":"الرس","value":20},{"name":"المذنب","value":10},{"name":"البكيرية","value":10}]},
  {"id":"riyadh","name":"الرياض","base":9,"bonus":90,"cities":[{"name":"الرياض","value":50},{"name":"الدرعية","value":30},{"name":"الخرج","value":20},{"name":"الدوادمي","value":20},{"name":"المجمعة","value":20},{"name":"وادي الدواسر","value":20}]},
  {"id":"eastern","name":"الشرقية","base":11,"bonus":110,"cities":[{"name":"الدمام","value":40},{"name":"الخبر","value":30},{"name":"الأحساء","value":30},{"name":"الجبيل","value":30},{"name":"حفر الباطن","value":20},{"name":"الخفجي","value":20}]},
  {"id":"makkah","name":"مكة المكرمة","base":7,"bonus":70,"cities":[{"name":"مكة المكرمة","value":50},{"name":"جدة","value":40},{"name":"الطائف","value":30},{"name":"رابغ","value":20},{"name":"القنفذة","value":20}]},
  {"id":"bahah","name":"الباحة","base":3,"bonus":30,"cities":[{"name":"الباحة","value":30},{"name":"بلجرشي","value":20},{"name":"المخواة","value":20},{"name":"المندق","value":10}]},
  {"id":"asir","name":"عسير","base":5,"bonus":50,"cities":[{"name":"أبها","value":40},{"name":"خميس مشيط","value":30},{"name":"محايل","value":20},{"name":"بيشة","value":20},{"name":"النماص","value":20}]},
  {"id":"jazan","name":"جازان","base":3,"bonus":30,"cities":[{"name":"جازان","value":30},{"name":"صبيا","value":20},{"name":"أبو عريش","value":10},{"name":"فرسان","value":20}]},
  {"id":"najran","name":"نجران","base":6,"bonus":60,"cities":[{"name":"نجران","value":30},{"name":"شرورة","value":20},{"name":"حبونا","value":10},{"name":"يدمة","value":10}]},
];

// Questions needed to resolve a region at a difficulty.
// difficulty: "easy" | "medium" | "hard" (anything else = medium).
export function neededForDifficulty(base, difficulty) {
  if (difficulty === "easy") return Math.max(3, Math.round(base * 0.6));
  if (difficulty === "hard") return Math.round(base * 1.5);
  return base;
}
