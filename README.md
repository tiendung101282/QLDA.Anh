# Chụp ảnh hiện trường - Web App Chụp Ảnh / Video Dự Án

Web app (PWA) cá nhân chạy trực tiếp trên **Safari iPhone**, hỗ trợ lưu trữ ngoại tuyến (offline) bằng IndexedDB + Service Worker.

## Tính năng chính
1. **Quản lý theo từng dự án riêng**: Tạo, tìm kiếm, sửa, xóa dự án.
2. **Tự động truy xuất GPS & Địa điểm**: Tự động lấy tọa độ (`Lat, Lng, ±m`) và dịch sang tên đường/địa chỉ khi có mạng.
3. **Chụp ảnh / Quay video hiện trường**:
   - Hỗ trợ gọi **Camera gốc iPhone** (cho ảnh/video nét tối đa, zoom/HDR) hoặc **Camera trực tiếp trong web**.
   - Hỗ trợ nhập nhiều ảnh/video từ Thư viện iPhone.
4. **Lưu bản gốc sạch về Ảnh iPhone**:
   - Toàn bộ ảnh/video gốc lưu sạch **không chèn chữ/tọa độ**.
   - Nút **Lưu bản gốc vào Ảnh iPhone** dùng Web Share API iOS để lưu thẳng vào ứng dụng Ảnh của iPhone như ảnh chụp bình thường.
5. **Ghi chú & Vẽ tay nhanh sơ đồ nhà, đất**:
   - Ghi chú có thẻ chèn nhanh (`Hiện trạng`, `Kích thước`, `Đường`, `Hướng`, `Liên hệ`).
   - Bảng vẽ cảm ứng hỗ trợ Bút vẽ, Đường thẳng, Khung chữ nhật, Mũi tên, Chèn chữ kích thước, Tẩy, Lưới ô vuông, Hoàn tác/Làm lại.
6. **Xuất báo cáo PDF**:
   - Tự động tạo file PDF A4 ngay trên máy (hoạt động cả khi mất mạng) với đầy đủ **Tên dự án, Địa điểm, Tọa độ GPS**, ghi chú, sơ đồ vẽ tay và ảnh hiện trường (1 hoặc 2 ảnh/trang).

## Cách cài lên màn hình chính điện thoại (Bắt buộc HTTPS)
> **Lưu ý:** Trình duyệt di động yêu cầu chạy qua **HTTPS** mới cho phép truy cập **GPS** và **Camera**.

### Trên iPhone (Safari)
1. Mở đường dẫn `https://...` bằng **Safari** trên iPhone.
2. Nhấn **Chia sẻ (⬆️)** -> **Thêm vào MH chính (Add to Home Screen)** -> **Thêm**.

### Trên Android (Chrome / Edge)
1. Mở đường dẫn `https://...` bằng **Chrome** trên Android.
2. Nhấn biểu tượng **Menu (`⋮`)** ở góc trên bên phải -> **Thêm vào màn hình chính** hoặc **Cài đặt ứng dụng (Install app)**.
