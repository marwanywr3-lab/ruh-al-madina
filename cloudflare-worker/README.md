# بلبل Location — سيرفر الأونلاين (Cloudflare Worker + Durable Object)

غرفة لكل مباراة (`GameRoom` Durable Object، تخزين SQLite)، حالة موثوقة من
السيرفر، بنك الأسئلة الـ٦٠٠ داخل السيرفر (`questions.js`) فالإجابة الصحيحة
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

## ملاحظات
- إذا تغيّر اسم الـWorker/النطاق الفرعي، حدّث `ONLINE_API` الافتراضي في
  `index.html` أو مرّر `?api=https://...` للتجربة.
- `questions.js` مرآة `../questions.json` و`cities.js` مرآة مدن `REGIONS`
  في `index.html` — حدّثها مع أي تغيير بالأسئلة/المدن ثم أعد النشر.
- حدود الخطة المجانية: WebSocket hibernation + استطلاع احتياطي بطيء
  (٢٫٥ ث أول دقيقتين من انقطاع الـWS ثم ~٨ ث، وصفر طلبات والصفحة مخفية).
