1. Create a PostgreSQL database (13+) on your host and set DATABASE_URL. Tables are created automatically on start (existing data is kept; min price becomes $0.30 and the manual M-Pesa option is added once).
2. cp .env.example .env, fill it. npm install && npm start
3. Site: / · Admin: /admin.html (callback URLs are shown, with Copy buttons, in Admin → M-Pesa)
   - STK Push callback: BASE_URL/api/pay/stk/CALLBACK_SECRET (old /api/mpesa/callback/… still works)
   - C2B confirmation: BASE_URL/api/pay/c2b/CALLBACK_SECRET/confirm
   - C2B validation:   BASE_URL/api/pay/c2b/CALLBACK_SECRET/validate
   - IntaSend webhook: BASE_URL/api/intasend/webhook
   (Safaricom rejects URLs containing "mpesa", which is why the new paths avoid it.)
4. Videos are saved on this server's disk (UPLOAD_DIR, default ./uploads). Point UPLOAD_DIR to a persistent folder outside the app folder so redeploys don't delete them, and back it up.
5. Thumbnails: made automatically in the admin browser when you pick a video (drag the slider to choose the frame). If ffmpeg is installed on the server it also fills in a missing thumbnail, duration and a 30s preview automatically.
6. Manual M-Pesa codes: Admin → M-Pesa → fill Till/Paybill, click "Register C2B URLs". Customers then pay by hand and paste the code; it is verified against Safaricom's confirmation. Unverified codes wait in Recent orders for you to Approve.
