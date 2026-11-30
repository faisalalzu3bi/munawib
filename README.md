# مُناوب · Munawib: نشر التطبيق الحي (Supabase + Vercel)

يعمل التطبيق بوضعين من نفس الملف:

| الوضع | متى | الحفظ | الذكاء الاصطناعي |
|---|---|---|---|
| **عرض محلي** | بدون `config.js` (رابط Claude الحالي أو فتح الملف مباشرة) | المتصفح فقط | Claude داخل claude.ai، وإلا قواعد محلية |
| **سحابي** | مع `config.js` على Vercel | قاعدة Supabase لكل حساب | دالة `munawib-ai` على الخادم (المفتاح السري هناك فقط) |

## محتويات المجلد

```
web/index.html               التطبيق (هو اللي ينشر على Vercel)
web/config.example.js        انسخه إلى config.js وحط رابط Supabase والمفتاح العام
web/vercel.json              ترويسات أمان
supabase/schema.sql          الجداول + قواعد RLS + دالة تأكيد الاستلام
supabase/functions/munawib-ai/index.ts   وسيط Claude الآمن (Edge Function)
supabase/.env.example        مثال الأسرار (لا يُرفع الملف الحقيقي)
.gitignore                   يمنع رفع .env إلى GitHub
```

## الخطوات (حوالي 20 دقيقة)

### 1) Supabase: قاعدة البيانات وتسجيل الدخول
1. أنشئ مشروعاً في supabase.com (New project).
2. افتح **SQL Editor**، والصق محتوى `supabase/schema.sql` كاملاً، ثم اضغط **Run**. الملف آمن لو شغّلته أكثر من مرة.
3. في **Authentication > Providers > Email**: خلّ Email مفعّلاً. للعرض في الهاكاثون تقدر تطفي "Confirm email" حتى يدخل الحساب الجديد مباشرة.
4. في **Authentication > URL Configuration**: حط رابط Vercel (بعد الخطوة 3) في Site URL.
5. من **Project Settings > API** انسخ `Project URL` و `anon public key`.

### 2) دالة الذكاء الاصطناعي (المفتاح السري بالخادم فقط)
```bash
npm i -g supabase            # أو: brew install supabase/tap/supabase
supabase login
supabase link --project-ref YOUR-PROJECT-REF
cp supabase/.env.example supabase/.env   # وحط مفتاح Anthropic الحقيقي داخله
supabase secrets set --env-file supabase/.env
supabase functions deploy munawib-ai
```
بدل سطر الأوامر تقدر من لوحة Supabase: **Edge Functions > Deploy new function** والصق `index.ts`، ثم **Edge Functions > Secrets** وأضف `ANTHROPIC_API_KEY`.

تستخدم الدالة النموذج `claude-opus-5-5`، وتتحقق من أن المستخدم مسجّل دخول، وتسمح بـ 60 طلباً في الساعة لكل مستخدم.

**فحص سريع:** افتح رابط الدالة في المتصفح (`https://<project-ref>.supabase.co/functions/v1/munawib-ai`). لازم يظهر `"ok":true`. لو ظهر `false` فالسبب مكتوب في خانة `error` (مفتاح ناقص، رصيد، أو نموذج غير متاح). ولو تعطّل الذكاء الاصطناعي داخل التطبيق، يظهر السبب في رسالة أسفل الشاشة وفي لوحة «العقل».

### 3) Vercel: الرابط الحي
1. انسخ `web/config.example.js` إلى `web/config.js` وعبّئ القيمتين من الخطوة 1.
2. ارفع المجلد إلى مستودع GitHub (الملف `.gitignore` يمنع رفع `.env`).
3. في vercel.com: **Add New > Project**، واختر المستودع، و**Root Directory = `web`**، بدون أي أمر build، ثم **Deploy**.
4. ارجع للخطوة 1.4 وحط الرابط، ولو تبي اقفل الدالة على موقعك: `supabase secrets set ALLOWED_ORIGIN=https://<your-app>.vercel.app`.

> **ليش `config.js` مسموح يكون علني؟** رابط المشروع والمفتاح العام (anon) مصمّمة لتكون في الواجهة، وكل الحماية في قواعد RLS. الممنوع في الواجهة هو `service_role` ومفتاح Anthropic، وهذولا ما يطلعون من Supabase أبداً.

## اختبار الدليل (الجزء 3)
- [ ] **التحديث:** سجّل حساباً، أضف رسالة وأقفل المهمة، ثم حدّث الصفحة. لازم تبقى المهمة.
- [ ] **الخروج والدخول:** اضغط "خروج" ثم ادخل مرة ثانية. لازم ترجع نفس الوردية.
- [ ] **حسابان:** حساب ثانٍ بوحدة مختلفة ما يشوف أي شيء من بيانات الأول. وحساب بنفس الوحدة يشوف فقط تقرير التسليم بعد إنهاء الوردية وطباعتها (يظهر له شريط "تسليم بانتظارك" وزر "استلمت").
- [ ] **بدون دخول:** افتح الرابط في نافذة خاصة، وما يظهر إلا شاشة الدخول. قاعدة البيانات ترفض أي طلب بدون حساب.
- [ ] **المساعد:** اكتب "أضف مهمة: فحص المضخة 3"، ولازم تظهر في تبويب المهام وتبقى بعد التحديث.

تمّ اختبار قواعد RLS على PostgreSQL 16 بثلاث حسابات قبل التسليم. النتائج: الحساب الثاني ما يشوف الوردية المفتوحة، وما يقدر يعدّل مهام غيره، وما يقدر يزوّر خانة المستلِم. حساب الوحدة الأخرى ما يشوف شيئاً، والزائر بدون حساب مرفوض.

## قائمة الأمان قبل كل نشر
- لا مفاتيح سرية في `web/` (ابحث عن `sk-ant` و `service_role`، ولازم يرجع البحث فاضي).
- الملف `.env` غير مرفوع (`git status` ما يظهره).
- RLS مفعّلة على كل الجداول (Supabase > Database > Tables: لازم يظهر "RLS enabled").
- شغّل **Advisors > Security Advisor** في Supabase وراجع النتائج.
- البيانات الشخصية محصورة في الاسم الظاهر والوحدة، والبريد يبقى في نظام الدخول فقط.
