1. Create a PostgreSQL database (13+) on your host and set DATABASE_URL. Tables are created automatically on start.
2. cp .env.example .env, fill it. npm install && npm start
3. Site: / · Admin: /admin.html · M-Pesa callback: BASE_URL/api/mpesa/callback/CALLBACK_SECRET · IntaSend webhook: BASE_URL/api/intasend/webhook
4. Videos are saved on this server's disk (UPLOAD_DIR, default ./uploads). Point UPLOAD_DIR to a persistent folder outside the app folder so redeploys don't delete them, and back it up.
