/* image-optimizer.js — nén ảnh khi tải lên + tối ưu dữ liệu đã lưu.
   Nạp TRƯỚC app.js:  <script src="image-optimizer.js"></script>
   Không phụ thuộc thư viện ngoài, chạy hoàn toàn trong trình duyệt. */

const IMG_PRESETS = {
  cover:  { maxSide: 520, quality: 0.82 },  // bìa truyện (hiển thị tối đa ~176px, x2 cho màn retina)
  bg:     { maxSide: 960, quality: 0.68 },  // ảnh nền ngăn; bị làm tối nên có thể nén mạnh
  decor:  { maxSide: 600, quality: 0.85 },  // đồ trang trí, giữ kênh trong suốt
  avatar: { maxSide: 256, quality: 0.85 },
  wall:   { maxSide: 1920, quality: 0.72 }  // ảnh tường căn phòng
};

const dataUrlBytes = (s) => Math.round(((s.length - s.indexOf(",") - 1) * 3) / 4);

// Nhận File/Blob hoặc data URL. Trả về data URL đã nén (hoặc bản gốc nếu nén không có lợi).
async function optimizeImage(source, preset = IMG_PRESETS.cover) {
  const isString = typeof source === "string";
  const blob = isString ? await (await fetch(source)).blob() : source;

  // Giữ nguyên GIF (nén lại sẽ mất hoạt ảnh) và ảnh không phải raster
  if (blob.type === "image/gif" || !blob.type.startsWith("image/")) {
    return isString ? source : readAsDataUrl(blob);
  }

  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, preset.maxSide / Math.max(bitmap.width, bitmap.height)); // không phóng to
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  let out = canvas.toDataURL("image/webp", preset.quality);
  // Trình duyệt không mã hóa được WebP sẽ trả PNG -> dùng JPEG (trừ khi là PNG trong suốt)
  if (!out.startsWith("data:image/webp") && blob.type !== "image/png") {
    out = canvas.toDataURL("image/jpeg", preset.quality);
  }

  const original = isString ? source : await readAsDataUrl(blob);
  return dataUrlBytes(out) < dataUrlBytes(original) ? out : original;
}

const readAsDataUrl = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

// Quét toàn bộ dữ liệu hiện có và nén các ảnh data: URL. Trả về {before, after} (byte).
async function optimizeExistingData(books, profile, onProgress = () => {}) {
  const isData = (s) => typeof s === "string" && s.startsWith("data:image/");
  const jobs = [];
  const add = (obj, key, preset) => { if (isData(obj?.[key])) jobs.push({ obj, key, preset }); };

  add(profile, "avatar", IMG_PRESETS.avatar);
  add(profile?.room, "wallImage", IMG_PRESETS.bg);
  for (const b of books) {
    add(b, "cover", IMG_PRESETS.cover);
    add(b, "background", IMG_PRESETS.bg);
    for (const d of b.decorations || []) add(d, "src", IMG_PRESETS.decor);
    for (const v of b.volumes || []) add(v, "src", IMG_PRESETS.cover);
    add(b.journal, "panel", IMG_PRESETS.cover);
  }
  for (const a of profile?.assets || []) add(a, "src", IMG_PRESETS.decor);
  for (const d of profile?.room?.wallDecor || []) add(d, "src", IMG_PRESETS.decor);

  let before = 0, after = 0, done = 0;
  for (const { obj, key, preset } of jobs) {
    const old = obj[key];
    before += dataUrlBytes(old);
    try { obj[key] = await optimizeImage(old, preset); } catch { /* giữ ảnh cũ nếu lỗi */ }
    after += dataUrlBytes(obj[key]);
    onProgress(++done, jobs.length);
  }
  return { before, after, count: jobs.length };
}

const formatMB = (n) => (n / 1048576).toFixed(2) + " MB";

// Mã hóa canvas có kênh trong suốt: WebP nhẹ hơn PNG nhiều lần; trình duyệt không hỗ trợ thì dùng PNG.
function encodeCanvas(canvas, quality = 0.9) {
  const webp = canvas.toDataURL("image/webp", quality);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}

// Độ sáng trung bình 0..1 của một ảnh (dùng để cân bằng các ảnh nền sáng/tối khác nhau).
async function imageLuma(src) {
  const blob = await (await fetch(src)).blob();
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = c.height = 16;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, 16, 16);
  bmp.close();
  const d = ctx.getImageData(0, 0, 16, 16).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
  return Math.round((sum / 256) * 100) / 100;
}
