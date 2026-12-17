# GOTKINGShop — เว็บเติมเกมพร้อมระบบหลังบ้าน (Node.js + Express)

## วิธีติดตั้งและรันบนเครื่องหรือโฮสต์ (VPS / Render / Railway)
1. ติดตั้ง Node.js (เวอร์ชัน 18 ขึ้นไป)
2. เปิด Terminal ในโฟลเดอร์นี้แล้วรัน:
   ```bash
   npm install
   npm start
   ```
3. เปิดเบราว์เซอร์ไปที่ `http://localhost:3000`
4. ตั้งค่ารหัสผ่านแอดมินผ่าน Environment Variable `ADMIN_PIN` (ค่าเริ่มต้นคือ `1234`)

## API สำหรับหลังบ้าน
- `GET /api/catalog` — ดึงข้อมูลเรทราคาและตั้งค่าร้าน
- `PUT /api/admin/catalog` — อัปเดตเรทราคา (ส่ง Header `x-admin-pin`)
- `POST /api/orders` — สร้างออเดอร์ใหม่
- `GET /api/admin/orders` — ดูออเดอร์ทั้งหมด (ส่ง Header `x-admin-pin`)
- `PATCH /api/admin/orders/:orderId` — อัปเดตสถานะออเดอร์
