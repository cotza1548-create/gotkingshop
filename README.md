# GOTKINGShop — Game Top-Up Web App (Auto SlipOK + Discord Bot)

## ระบบอัตโนมัติในเวอร์ชันนี้
1. **ตรวจสลิปอัตโนมัติ (SlipOK API)**: ตรวจยอดโอน ชื่อบัญชีผู้รับ และกันสลิปซ้ำกับธนาคารทันที เมื่อผ่านจะเปลี่ยนสถานะเป็น `กำลังเติม` อัตโนมัติ
2. **แจ้งเตือนเข้า Discord ทันที**: ส่งเลขออเดอร์ เกม แพ็กเกจ และ UID/Open ID/Username เข้าห้อง Discord
3. **ปิดออเดอร์อัตโนมัติผ่าน Discord Bot**: เมื่อแอดมินส่งรูปหลักฐานการเติมลงในห้อง Discord (หรือ Reply ข้อความออเดอร์) บอทจะเปลี่ยนสถานะออเดอร์บนหน้าเว็บเป็น `เติมสำเร็จ` ให้อัตโนมัติทันที

## การรันบนเครื่องหรือ Render
- Build Command: `npm install`
- Start Command: `npm start`
- เข้าหลังบ้าน: กด `Admin` ท้ายเว็บ หรือเข้า `/#admin` (User: `admin` / Pass: `gotking2026`) -> ไปที่แท็บ `ตั้งค่าร้าน & รับเงิน` เพื่อวาง SlipOK API Key, Discord Bot Token และ Discord Channel ID
