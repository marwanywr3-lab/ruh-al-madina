# بلبل Location — سيرفر الأونلاين (Cloudflare Worker + Durable Object)

غرفة لكل مباراة (`GameRoom` Durable Object، تخزين SQLite)، حالة موثوقة من
السيرفر، بنك الأسئلة الـ٢٠٠٠ النصي من بلبل داخل السيرفر (`questions.js`) فالإجابة الصحيحة
ما توصل جوالات اللاعبين/الشاشة قبل الكشف (الهوست بس يشوفها معلّمة).
مزامنة WebSocket مع Hibernation وping تلقائي، واحتياطي استطلاع بطيء من
الواجهة. الغرف تنتهي بعد ١٢ ساعة خمول. CORS: `https://marwanywr3-lab.github.io`
+ localhost للتطوير.

## النشر (مرة واحدة)

الواجهة تتوقع السيرفر على:
`https://ruh-al-madina-api.barboodmarwan.workers.dev`

### الطريقة أ: Workers Builds من GitHub (نفس ألعاب مروان الثانية)
1. Cloudflare Dashboard ← Workers & Pages ← Create ← Worker، اسمه `ruh-al-madina-api`.
2. اربطه بمستودع `marwanywr3-lab/ruh-al-madina` (Workers Builds):
   - Production branch: `main`
   - Root directory: `cloudflare-worker`
   - Build command: (فارغ)
   - Deploy command: `npx wrangler deploy`
3. أول نشر ينشئ الـDurable Object والـmigration من `wrangler.toml` تلقائيًا.

### الطريقة ب: Wrangler من الجهاز
```bash
cd cloudflare-worker
npx wrangler login
npx wrangler deploy
```

## التحقق بعد النشر
- `GET /health` ← `{"ok":true,"service":"ruh-al-madina-api","rooms":true,...}`
- افتح اللعبة ← 🌐 أونلاين ← أنشئ غرفة، وادخل من جوال ثانٍ بالرمز.

## قواعد أغلبية المنطقة (اللعب الحالي)

الكابتن صاحب الدور يختار **منطقة** من الـ١٣، ويجي سؤال من بنك المنطقة
بمستوى صعوبة الغرفة. صح = نقطة تقدّم في المنطقة +١٠ نقاط وصاحبها يختار
المنطقة الجاية؛ غلط = سرقة لبقية الكباتن؛ إذا غلط الكل (أو انتهى الوقت/
الهوست كشف أو تخطى) ينحسب السؤال على المنطقة بدون نقطة وينتقل الدور.
المنطقة تُؤخذ كاملة لصاحب الأغلبية عند اكتمال أسئلتها، أو قبلها فور ما
تصير الأغلبية مستحيلة اللحاق (المتصدّر > الثاني + الأسئلة الباقية).
التعادل على الأول عند الاكتمال يزيد اللازم واحد وسؤال الحسم يتلعب
مباشرة في نفس المنطقة (بعد `next`) لين تنحسم. تنتهي الحلقة بأخذ كل
المناطق، أو بلوغ حد أسئلة الحلقة (`limit` أصغر من ٩٩٩)، أو إنهاء الهوست.

الصعوبة تُختار عند إنشاء الغرفة: `difficulty: "easy"|"medium"|"hard"`
(سهل/متوسط/صعب، الافتراضي متوسط؛ تُقبل أيضًا داخل `settings.difficulty`،
ويقدر الهوست يغيّرها من اللوبي بإجراء `settings`). الأسئلة من حقل `d`
بالبنك (سهل=١، متوسط=٢، صعب=٣)؛ إذا خلص مستوى المنطقة يجي أقرب مستوى
(وعند التعادل الأسهل)، وإذا خلصت أسئلة المنطقة كلها يجي من العام/
الرمضاني بنفس الترتيب، بدون تكرار ما دام فيه جديد.

| المنطقة | سهل | متوسط (base) | صعب | مكافأة أخذها |
|---|---|---|---|---|
| الشرقية `eastern` | 7 | 11 | 17 | +110 |
| الرياض `riyadh` | 5 | 9 | 14 | +90 |
| الحدود الشمالية `northern` / تبوك `tabuk` / المدينة `madinah` / مكة `makkah` | 4 | 7 | 11 | +70 |
| حائل `hail` / الجوف `jouf` / نجران `najran` | 4 | 6 | 9 | +60 |
| عسير `asir` / القصيم `qassim` | 3 | 5 | 8 | +50 |
| جازان `jazan` / الباحة `bahah` | 3 | 3 | 5 | +30 |
| **المجموع** | **52** | **82** | **128** | |

الصيغ: سهل = `max(3, round(base*0.6))`، صعب = `round(base*1.5)`،
المكافأة = `base*10`. مصدرها `cities.js` (`REGIONS_META` فيه
`id/name/base/bonus/cities` + `neededForDifficulty(base, difficulty)`).

## عقد الحالة والإجراءات (للواجهة)

- الحالة: `settings.difficulty`، و`game.regions = { [regionId]:
  { needed, answered, progress: [نقاط كل فريق], owner: null|teamIdx,
  bonus } }`، و`game.tiebreakRegionId` (null أو المنطقة المتعادلة)،
  و`game.played/totalNeeded/questionLimit/limit`، و`teams[].regions`
  (عدد المناطق المأخوذة). `game.claimed` و`game.regionDone` و
  `teams[].cities` أسماء قديمة مهملة تعكس المالك/العدد نفسه.
- `game.current = { regionId, regionName, bonus, value: 10, needed,
  answered, progress, tiebreak, q, opts, d, difficulty, tried,
  eliminated, poll, steal, lastAnswer, deadline }` (`correctIdx`
  للهوست بس قبل الكشف؛ `cityId: null` و`cityName` = اسم المنطقة
  توافقًا قديمًا).
- اختيار المنطقة: إجراء `chooseRegion { team, regionId }` (الكابتن أو
  الهوست نيابة؛ `team` اختياري للهوست = صاحب الدور). `chooseCity
  { cityId: "riyadh-0" }` اسم قديم يحوّل البادئة لمنطقتها.
- بقية الإجراءات كما هي: `answer {team,optIdx}`، `lifeline
  {team,kind:"fifty"|"audience"}`، `next`، وللهوست: `settings`
  (منها `difficulty/limit/timerSec/teamCount/mode/episode`)، `teams`،
  `setCaptain`، `start {firstTeam}`، `pause`، `undo`،
  `adjustPoints {team,delta}`، `kick {playerId}`، `changeQuestion`،
  `skipRegion` (و`skipCity` اسم قديم)، `forceCorrect/forceWrong
  {team}`، `reveal`، `setChooser {team}`، `endEpisode`، `toLobby`،
  `closeRoom`. وللكابتن أيضًا `setTeam {team}` باللوبي.
- أحداث `game.lastResult.type`: `question/correct/wrong/timeout/
  noWinner/tiebreak/regionWon/choose/start/pause/resume/undo/points/
  kick/captain/lifeline/changeQ/done/lobby/closed`، مع
  `team/regionId/regionName/value/bonus/progress/needed/answered/
  owner/clinched/tiebreak/questionWinner/msg` حسب الحدث.

## ملاحظات
- إذا تغيّر اسم الـWorker/النطاق الفرعي، حدّث `ONLINE_API` الافتراضي في
  `index.html` أو مرّر `?api=https://...` للتجربة.
- `questions.js` مرآة `../questions.json` و`cities.js` فيه مناطق
  ومدن `REGIONS` في `index.html` — حدّثها مع أي تغيير بالأسئلة/المدن
  ثم أعد النشر.
- حدود الخطة المجانية: WebSocket hibernation + استطلاع احتياطي بطيء
  (٢٫٥ ث أول دقيقتين من انقطاع الـWS ثم ~٨ ث، وصفر طلبات والصفحة مخفية).
