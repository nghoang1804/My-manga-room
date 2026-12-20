const STORAGE_KEY = "personal_manga_bookshelf_v3";
const PROFILE_STORAGE_KEY = "personal_manga_profile_v1";
// Chế độ chỉ xem: mở trang với ?view=1 (dành cho bạn bè). Luôn đọc dữ liệu từ bookshelf.data.js, không ghi gì vào trình duyệt người xem.
const VIEW_ONLY = new URLSearchParams(location.search).has("view");
const mqPhone = matchMedia("(max-width: 640px)");
function getStoredColumns() { const n = Number(profile.room?.columnChoice ?? 3); return Number.isInteger(n) && n >= 1 && n <= 6 ? n : 3; }
// Trên điện thoại tối đa 2 cột; JS và CSS dùng chung một con số nên các tầng kệ không bị lệch hàng.
function getColumns() { const n = getStoredColumns(); return mqPhone.matches ? Math.min(n, 2) : n; }
const debounce = (fn, ms = 150) => { let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); }; };
let toastTimer;
function toast(msg, ms = 3200) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

const STATUS_LABELS = {
  reading: "Đang đọc",
  completed: "Hoàn thành",
  planned: "Sắp đọc",
  paused: "Tạm dừng"
};

let books = [];
let profile = {
  shelfTitle: "Tủ Trưng Bày Manga",
  avatar: ""
};
let currentFilter = "all";
let currentTag = "";
let fileSavedAt = 0; // thời điểm lưu của bookshelf.data.js, để biết file hay trình duyệt mới hơn
let dirHandle = null;

// =========================================================
// 1. KHỞI TẠO & TẢI DỮ LIỆU + HỒ SƠ CÁ NHÂN (AVATAR & TÊN TỦ)
// =========================================================
async function init() {
  if (VIEW_ONLY) {
    document.body.classList.add("view-only");
    document.getElementById("shelfCustomTitle").contentEditable = "false";
  }
  loadInitialData();
  if (!VIEW_ONLY) {
    await restoreLocalDatabase();
    await restoreDirHandle();
  }
  applyProfileUI();
  bindEvents();
  bindRoom();
  bindDecorStudio();
  applyRoom();
  bindExpansion();
  mqPhone.addEventListener("change", () => renderAll());
  bindCursorGlow();
  renderAll();
  scheduleBgLuma();
}

function loadInitialData() {
  const defaultData = window.INITIAL_BOOKSHELF || window.BOOKSHELF_OFFLINE || {};
  const defaultBooks = defaultData.books || [];

  // Khôi phục Avatar & Tên tủ từ file data hoặc localStorage
  if (defaultData.profile) {
    profile = { ...profile, ...defaultData.profile };
    fileSavedAt = Number(defaultData.profile.savedAt) || 0;
  }
  const cachedProfile = VIEW_ONLY ? null : localStorage.getItem(PROFILE_STORAGE_KEY);
  if (cachedProfile) {
    try {
      profile = { ...profile, ...JSON.parse(cachedProfile) };
    } catch {
      // Bỏ qua nếu lỗi
    }
  }

  const cachedBooks = VIEW_ONLY
    ? null
    : localStorage.getItem(STORAGE_KEY) || localStorage.getItem("personal_manga_bookshelf_v2");

  if (cachedBooks) {
    try {
      const parsed = JSON.parse(cachedBooks);
      if (Array.isArray(parsed)) {
        books = parsed.map(normalizeBook);
        updateSaveStatus(`Lưu nháp trình duyệt • ${books.length} tác phẩm`, false);
        return;
      }
    } catch (e) {
      console.warn("Lỗi đọc cache:", e);
    }
  }

  books = structuredClone(defaultBooks).map(normalizeBook);
  updateSaveStatus(`Dữ liệu từ bookshelf.data.js • ${books.length} tác phẩm`, false);
}

function applyProfileUI() {
  const titleEl = document.getElementById("shelfCustomTitle");
  const avatarImg = document.getElementById("brandAvatarImg");
  const avatarPlaceholder = document.getElementById("brandAvatarPlaceholder");

  if (titleEl) {
    titleEl.textContent = profile.shelfTitle || "Tủ Trưng Bày Manga";
  }

  if (profile.avatar) {
    avatarImg.src = profile.avatar;
    avatarImg.hidden = false;
    avatarPlaceholder.hidden = true;
  } else {
    avatarImg.hidden = true;
    avatarPlaceholder.hidden = false;
  }
}

// Lưu một lần, ưu tiên IndexedDB (dung lượng lớn). localStorage chỉ là phương án dự phòng,
// và được dọn đi khi IndexedDB đã lưu thành công để không chiếm hạn mức ~5 MB.
async function persistAll() {
  if (VIEW_ONLY) return;
  syncActiveRoomSettings();
  profile.savedAt = Date.now();

  let stored = false;
  try { await saveLocalDatabase(); stored = true; } catch (e) { console.warn("IndexedDB không khả dụng:", e); }
  if (stored) {
    try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(PROFILE_STORAGE_KEY); } catch { /* bỏ qua */ }
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(books));
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
      stored = true;
    } catch { /* hết bộ nhớ */ }
  }

  if (dirHandle) {
    try {
      const payload = buildPayload();
      const jsonFile = await dirHandle.getFileHandle("bookshelf.json", { create: true });
      const jsonWritable = await jsonFile.createWritable();
      await jsonWritable.write(JSON.stringify(payload, null, 2));
      await jsonWritable.close();

      const jsFile = await dirHandle.getFileHandle("bookshelf.data.js", { create: true });
      const jsWritable = await jsFile.createWritable();
      await jsWritable.write(`window.INITIAL_BOOKSHELF = ${JSON.stringify(payload, null, 2)};\n`);
      await jsWritable.close();

      updateSaveStatus(`Đã tự động lưu vào thư mục • ${books.length} tác phẩm`, true);
      return;
    } catch (err) {
      console.error("Không thể ghi file:", err);
      pendingDirHandle = dirHandle; // giữ lại để bấm "Kết nối lại" một lần là xong
      dirHandle = null;
      updateFolderButton();
      updateSaveStatus(`Mất quyền thư mục (đã lưu tạm) • ${books.length} tác phẩm`, false);
      return;
    }
  }
  updateSaveStatus(stored ? `Đã lưu trên thiết bị • ${books.length} tác phẩm` : "Bộ nhớ đầy — hãy xuất JSON để lưu", false);
}

function updateSaveStatus(text, isLinked) {
  const label = document.getElementById("saveStatusText");
  if (!label) return;
  label.textContent = text;
  label.classList.toggle("linked", isLinked);
}

// =========================================================
// 2. LỌC, SẮP XẾP & DỰNG TỦ SÁCH LIỀN KHỐI
// =========================================================
function getFilteredBooks() {
  const query = document.getElementById("searchInput").value.trim().toLowerCase();
  const sortBy = document.getElementById("sortSelect").value;

  return books
    .filter((b) => {
      if ((b.roomId || "main") !== activeRoomId()) return false;
      if (currentFilter === "favorite" && !b.favorite) return false;
      if (currentFilter !== "all" && currentFilter !== "favorite" && b.status !== currentFilter) {
        return false;
      }
      if (currentTag && b.format !== currentTag && !(b.tags || []).includes(currentTag)) return false;

      if (!query) return true;
      const haystack = [
        b.title,
        b.altTitle,
        b.author,
        b.format,
        b.notes,
        ...(b.tags || [])
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return haystack.includes(query);
    })
    .sort((a, b) => {
      if (sortBy === "manual") return 0;
      if (sortBy === "rating-desc") return (b.rating || 0) - (a.rating || 0);
      if (sortBy === "title-asc") return a.title.localeCompare(b.title, "vi");
      if (sortBy === "year-desc") return (b.yearRead || 0) - (a.yearRead || 0);
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
}

function renderAll() {
  const countAllEl = document.getElementById("countAll");
  if (countAllEl) countAllEl.textContent = books.filter(b=>(b.roomId||"main")===activeRoomId()).length;
  renderTagChips();
  renderUnifiedBookcase();
  refreshExpansion();
  updateBackupInfo();
}

function renderUnifiedBookcase() {
  const container = document.getElementById("mainBookshelfContainer");
  const filtered = getFilteredBooks();
  const columns = getColumns();
  container.style.setProperty("--columns", columns);

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-shelf">
        <h3>Chưa có tác phẩm nào khớp bộ lọc</h3>
        <p>Thử đổi từ khóa tìm kiếm hoặc bấm <strong>"+ Thêm bộ mới"</strong> để đặt truyện lên kệ.</p>
      </div>
    `;
    return;
  }

  const tiers = []; let row=[], used=0;
  for(const book of filtered){ const span=Math.min(columns,Math.max(1,Number(book.shelfSpan)||1)); if(used+span>columns){tiers.push(row);row=[];used=0;} row.push({book,span});used+=span;if(used===columns){tiers.push(row);row=[];used=0;} }
  if(row.length)tiers.push(row);
  container.replaceChildren();
  tiers.forEach(items=>{const tier=document.createElement('div');tier.className='shelf-tier';const grid=document.createElement('div');grid.className='shelf-cubbies-grid';grid.style.setProperty('--columns',columns);let slots=0;
    for(const {book,span} of items){const cubby=createBookCubby(book);cubby.style.gridColumn='span '+span;cubby.style.setProperty('--extra-height', (Math.max(1,Math.min(1.6,Number(book.shelfHeight)||1))-1)*200+'px');grid.append(cubby);slots+=span;}
    while(slots++<columns)grid.append(createEmptyCubby());const plank=document.createElement('div');plank.className='shelf-plank';plank.style.setProperty('--columns',columns);
    for(const {book,span} of items)plank.append(createShelfPlate(book,span));
    for(let i=items.reduce((s,x)=>s+x.span,0);i<columns;i++){const e=document.createElement('div');e.className='shelf-plate empty';e.setAttribute('aria-hidden','true');plank.append(e);}
    tier.append(grid,plank);container.append(tier);
  });
}

// =========================================================
// 3. TẠO TỪNG Ô NGĂN SẠCH SẼ
// =========================================================
function createBookCubby(book) {
  const cubby = document.createElement("div");
  cubby.className = "book-cubby";

  const backdrop = document.createElement("div");
  if (book.background) {
    backdrop.className = "cubby-backdrop has-custom-bg";
    backdrop.style.backgroundImage = `url("${book.background.replace(/"/g, '\\"')}")`;
  } else {
    backdrop.className = "cubby-backdrop default-manga-bg";
  }
  cubby.appendChild(backdrop);
  cubby.dataset.id = book.id;
  if (book.bgLuma != null) cubby.style.setProperty("--bg-luma", book.bgLuma);
  const glow = document.createElement("div");
  glow.className = "cubby-glow";
  glow.setAttribute("aria-hidden", "true");
  cubby.appendChild(glow);

  const stage = document.createElement("div");
  stage.className = "cubby-stage";
  stage.title = `${book.title}${book.rating ? ` — ${book.rating}/10` : ""}`;
  stage.addEventListener("click", () => pullBook(book, stage));
  stage.appendChild(createCleanCover(book));
  mountVolumes(book,stage);

  stage.tabIndex = 0; stage.setAttribute("role","button"); stage.setAttribute("aria-label",book.title); stage.addEventListener("keydown", e => {if(e.key === "Enter" || e.key === " "){e.preventDefault();pullBook(book, stage);}});
  stage.classList.add("display-" + (book.displayStyle || "front"));
  mountDecorations(book,cubby);
  stage.draggable=document.body.classList.contains("mode-edit"); cubby.addEventListener("dragstart",e=>e.dataTransfer.setData("text/plain",book.id)); cubby.addEventListener("dragover",e=>{if(document.body.classList.contains("mode-edit"))e.preventDefault();}); cubby.addEventListener("drop",e=>{e.preventDefault();if(!document.body.classList.contains("mode-edit"))return;const from=books.findIndex(b=>b.id===e.dataTransfer.getData("text/plain"));const to=books.indexOf(book);if(from<0||from===to)return;books.splice(to,0,books.splice(from,1)[0]);document.getElementById("sortSelect").value="manual";persistAll();renderAll();});
  cubby.appendChild(stage);
  mountCubbyEditor(book,cubby);
  return cubby;
}

// Bảng tên gắn trên cạnh ván gỗ: luôn hiện tên + tiến độ, không phụ thuộc hover (dùng được trên điện thoại).
function createShelfPlate(book, span) {
  const plate = document.createElement("div");
  plate.className = "shelf-plate";
  plate.style.gridColumn = "span " + span;
  plate.setAttribute("aria-hidden", "true");
  const name = document.createElement("strong");
  name.textContent = book.title;
  plate.append(name);
  plate.title = book.title;
  plate.addEventListener("click", () => openDetailModal(book.id));
  return plate;
}

function createEmptyCubby() {
  const empty = document.createElement("div");
  empty.className = "book-cubby empty-slot";
  empty.innerHTML = `
    <div class="cubby-backdrop default-manga-bg"></div>
    <div class="empty-slot-hint">+ Thêm bộ truyện</div>
  `;
  empty.addEventListener("click", () => openFormModal());
  return empty;
}

function createCleanCover(book) {
  const wrap = document.createElement("div");
  wrap.className = "clean-cover-display";
  const fallbackBg = "linear-gradient(145deg, #4b281e, #181310)";

  wrap.innerHTML = `
    ${
      book.cover
        ? `<img src="${escapeHtml(book.cover)}" alt="${escapeHtml(book.title)}" loading="lazy" decoding="async" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />`
        : ""
    }
    <div class="cover-fallback" style="display:${book.cover ? "none" : "flex"}; background:${fallbackBg}">
      <span>${escapeHtml(book.title)}</span>
      <small style="font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 500; opacity: 0.8;">${escapeHtml(book.author || "")}</small>
    </div>
    ${
      book.rating
        ? `<span class="passport-score-badge">${book.rating}<span class="star">★</span></span>`
        : book.favorite
          ? `<span class="passport-score-badge"><span class="star">★</span></span>`
          : ""
    }
  `;
  return wrap;
}

// =========================================================
// 4. MODAL XEM CHI TIẾT & THÊM / SỬA TRUYỆN
// =========================================================
function openDetailModal(id) {
  const book = books.find((b) => b.id === id);
  if (!book) return;

  const modal = document.getElementById("detailModal");
  const container = document.getElementById("detailContent");

  container.innerHTML = `
    <div class="modal-header">
      <span class="chip">${escapeHtml(book.format || "Manga")} • ${escapeHtml(STATUS_LABELS[book.status] || book.status)}</span>
      <button type="button" class="close-btn" onclick="document.getElementById('detailModal').close()">✕</button>
    </div>
    <div class="detail-layout">
      <div class="detail-cover">
        ${book.cover ? `<img src="${escapeHtml(book.cover)}" alt="${escapeHtml(book.title)}" />` : ""}
      </div>
      <div class="detail-info">
        <h2>${escapeHtml(book.title)} ${book.favorite ? "★" : ""}</h2>
        <p class="detail-alt">${escapeHtml(book.altTitle || "")} ${book.author ? `— Tác giả: ${escapeHtml(book.author)}` : ""}</p>

        <div class="detail-badges">
          ${book.progress ? `<span class="chip">Tiến độ: <strong>${escapeHtml(book.progress)}</strong></span>` : ""}
          ${book.rating ? `<span class="chip">Điểm: <strong>${book.rating}/10</strong></span>` : ""}
          ${book.yearRead ? `<span class="chip">Năm: ${book.yearRead}</span>` : ""}
          ${book.background ? `<span class="chip">🖼️ Có nền ô riêng</span>` : ""}
        </div>

        <div class="detail-badges">
          ${(book.tags || []).map((t) => `<span class="chip">#${escapeHtml(t)}</span>`).join("")}
        </div>

        <div class="detail-notes">${escapeHtml(book.notes || "Chưa có ghi chú cá nhân cho bộ này.")}</div>

        <div class="detail-actions">
          <button type="button" class="btn btn-primary" id="btnEditCurrent">✎ Chỉnh sửa & Đổi nền ô</button>
          <button type="button" class="btn btn-danger" id="btnDeleteCurrent">Xóa khỏi kệ</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById("btnEditCurrent").onclick = () => {
    modal.close();
    openFormModal(book);
  };

  document.getElementById("btnDeleteCurrent").onclick = async () => {
    if (confirm(`Xóa "${book.title}" khỏi kệ sách?`)) {
      books = books.filter((b) => b.id !== book.id);
      await persistAll();
      modal.close();
      renderAll();
    }
  };

  mountJournal(book,container);
  modal.showModal();
}

function openFormModal(book = null) {
  const form = document.getElementById("bookForm");
  form.reset();

  document.getElementById("formTitle").textContent = book ? "Chỉnh sửa tác phẩm" : "Thêm tác phẩm vào kệ";
  document.getElementById("bookId").value = book ? book.id : "";
  document.getElementById("title").value = book?.title || "";
  document.getElementById("altTitle").value = book?.altTitle || "";
  document.getElementById("author").value = book?.author || "";
  document.getElementById("format").value = book?.format || "Manga";
  document.getElementById("status").value = book?.status || "reading";
  document.getElementById("progress").value = book?.progress || "";
  document.getElementById("rating").value = book?.rating || "";
  document.getElementById("yearRead").value = book?.yearRead || new Date().getFullYear();
  document.getElementById("coverUrl").value = book?.cover || "";
  document.getElementById("bgUrl").value = book?.background || "";
  document.getElementById("favorite").checked = Boolean(book?.favorite);
  document.getElementById("tags").value = (book?.tags || []).join(", ");
  document.getElementById("notes").value = book?.notes || "";

  document.getElementById("displayStyle").value=book?.displayStyle||"front";
  document.getElementById("formModal").showModal();
}

// =========================================================
// 5. SỰ KIỆN & TIỆN ÍCH
// =========================================================
function bindEvents() {
  // Đổi Avatar khi bấm vào ảnh đại diện
  const avatarTrigger = document.getElementById("avatarTrigger");
  const avatarInput = document.getElementById("avatarFileInput");

  avatarTrigger.addEventListener("click", () => avatarInput.click());
  avatarInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    optimizeImage(file, IMG_PRESETS.avatar).then(async (url) => {
      profile.avatar = url;
      applyProfileUI();
      await persistAll();
    });
  });

  // Đổi tên tủ sách khi gõ trực tiếp trên tiêu đề
  const customTitleEl = document.getElementById("shelfCustomTitle");
  customTitleEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      customTitleEl.blur();
    }
  });
  customTitleEl.addEventListener("blur", async () => {
    const nextTitle = customTitleEl.textContent.trim() || "Tủ Trưng Bày Manga";
    customTitleEl.textContent = nextTitle;
    if (nextTitle !== profile.shelfTitle) {
      profile.shelfTitle = nextTitle;
      await persistAll();
    }
  });

  document.getElementById("searchInput").addEventListener("input", debounce(renderUnifiedBookcase, 150));
  document.getElementById("sortSelect").addEventListener("change", renderUnifiedBookcase);

  document.querySelectorAll("#statusFilters .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#statusFilters .tab-btn").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      currentFilter = btn.dataset.status;
      renderUnifiedBookcase();
    });
  });

  document.getElementById("btnLamp").addEventListener("click", (e) => {
    document.body.classList.toggle("lamp-on");
    e.currentTarget.classList.toggle("active");
  });


  document.getElementById("btnTheme").addEventListener("click", () => {
    document.body.classList.toggle("theme-light");
    document.body.classList.toggle("theme-dark");
  });

  document.getElementById("btnAddBook").addEventListener("click", () => openFormModal());

  document.getElementById("btnLinkFolder").addEventListener("click", linkFolder);

  document.getElementById("coverFile").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    optimizeImage(file, IMG_PRESETS.cover).then((url) => { document.getElementById("coverUrl").value = url; });
  });

  document.getElementById("bgFile").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    optimizeImage(file, IMG_PRESETS.bg).then((url) => { document.getElementById("bgUrl").value = url; });
  });

  document.getElementById("bookForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("bookId").value;
    const title = document.getElementById("title").value.trim();

    const bookData = {
      ...(books.find(b=>b.id===id)||{}),
      displayStyle: document.getElementById("displayStyle").value,
      id: id || `${slugify(title)}-${Date.now().toString(36)}`,
      title,
      altTitle: document.getElementById("altTitle").value.trim(),
      author: document.getElementById("author").value.trim(),
      format: document.getElementById("format").value,
      status: document.getElementById("status").value,
      progress: document.getElementById("progress").value.trim(),
      rating: parseFloat(document.getElementById("rating").value) || null,
      yearRead: Number(document.getElementById("yearRead").value) || null,
      cover: document.getElementById("coverUrl").value.trim(),
      background: document.getElementById("bgUrl").value.trim(),
      favorite: document.getElementById("favorite").checked,
      tags: document
        .getElementById("tags")
        .value.split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      notes: document.getElementById("notes").value.trim(),
      updatedAt: new Date().toISOString().slice(0, 10)
    };

    const prev = books.find((b) => b.id === id);
    if (prev && prev.background !== bookData.background) delete bookData.bgLuma;
    if (id) {
      const idx = books.findIndex((b) => b.id === id);
      if (idx !== -1) books[idx] = bookData;
    } else {
      books.unshift({...bookData, roomId:activeRoomId()});
    }

    await persistAll();
    document.getElementById("formModal").close();
    renderAll();
  });

  document.getElementById("btnManageData").addEventListener("click", () => {
    refreshDataModal();
    document.getElementById("dataModal").showModal();
  });

  document.getElementById("btnExportJson").addEventListener("click", () => {
    markBackup();
    downloadFile("bookshelf.json", JSON.stringify(buildPayload(), null, 2), "application/json");
    toast("Đã tải bookshelf.json — hãy cất ở nơi an toàn.");
  });

  document.getElementById("btnExportJs").addEventListener("click", () => {
    markBackup();
    downloadFile("bookshelf.data.js", `window.INITIAL_BOOKSHELF = ${JSON.stringify(buildPayload(), null, 2)};\n`, "text/javascript");
    toast("Đã tải bookshelf.data.js — chép đè vào thư mục web rồi đưa lên GitHub Pages.", 5000);
  });

  document.getElementById("btnOptimize").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const label = btn.textContent;
    btn.disabled = true;
    try {
      const { before, after, count } = await optimizeExistingData(books, profile, (i, n) => { btn.textContent = `Đang nén ${i}/${n}…`; });
      await persistAll();
      renderAll();
      refreshDataModal();
      toast(count ? `Đã nén ${count} ảnh: ${formatMB(before)} → ${formatMB(after)}` : "Không có ảnh nào cần nén.", 5000);
    } catch (err) {
      console.error(err);
      toast("Không nén được ảnh. Dữ liệu cũ vẫn được giữ nguyên.", 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  document.getElementById("btnCopyViewLink").addEventListener("click", async () => {
    if (!location.protocol.startsWith("http")) {
      toast("Link chỉ xem chỉ dùng được khi trang đã đưa lên web (ví dụ GitHub Pages). Khi đó thêm ?view=1 vào cuối địa chỉ.", 6500);
      return;
    }
    const url = `${location.origin}${location.pathname}?view=1`;
    try { await navigator.clipboard.writeText(url); toast("Đã sao chép link chỉ xem."); }
    catch { prompt("Sao chép link chỉ xem:", url); }
  });

  // Menu ••• tự đóng khi chọn một mục hoặc bấm ra ngoài
  document.querySelectorAll("#moreDropdown .dropdown-item").forEach((item) =>
    item.addEventListener("click", () => { document.getElementById("moreDropdown").hidden = true; }));
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".hud-dropdown-wrap")) document.getElementById("moreDropdown").hidden = true;
  });

  // Bấm ra ngoài ngăn kéo chi tiết thì đóng
  document.getElementById("detailModal").addEventListener("click", (e) => {
    if (e.target.id === "detailModal") e.currentTarget.close();
  });

  document.getElementById("importJsonFile").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(reader.result);
        const importedBooks = Array.isArray(parsed) ? parsed : parsed.books;
        if (!Array.isArray(importedBooks)) throw new Error("Cấu trúc JSON không hợp lệ");
        if (!confirm("Khôi phục JSON sẽ thay thế bộ sưu tập hiện tại. Tiếp tục?")) return;
        books = importedBooks.map(normalizeBook);
        if(!parsed.profile){profile.activeRoom="main";profile.room=copyData(roomList().find(r=>r.id==="main")?.settings||roomDefaults);applyRoom();}
        if (parsed.profile) {
          profile = { ...profile, ...parsed.profile };
          applyProfileUI();
          applyRoom();
        }
        await persistAll();
        renderAll();
        document.getElementById("dataModal").close();
      } catch (err) {
        alert("Không thể đọc file JSON: " + err.message);
      }
    };
    reader.readAsText(file);
  });

  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.close)?.close();
    });
  });
}

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function slugify(str) {
  return str
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeBook(b){
  const statusMap={"Đang đọc":"reading","Đã đọc xong":"completed","Tạm ngưng":"paused","Sắp đọc":"planned"};
  const n={...b,
    decorations: Array.isArray(b.decorations) ? b.decorations : b.decor ? [{id:"legacy",src:b.decor,x:b.decorX??80,y:76,size:b.decorSize??30,rotation:0,layer:1,name:"Ảnh cũ"}] : [],
    format:b.format||b.type||"Manga",
    status:b.status||statusMap[b.readStatus]||"planned",
    tags:b.tags||b.genres||[],
    progress:b.progress||String(b.chapters??""),
    yearRead:b.yearRead||null};
  // Chuẩn hóa về một schema duy nhất: bỏ các trường kiểu cũ sau khi đã chuyển đổi
  for(const k of ["type","readStatus","genres","chapters","decor","decorX","decorSize"])delete n[k];
  return n;
}
const roomDefaults={woodChoice:"walnut",wallChoice:"#191714",lightChoice:"#ffce91",lightPower:45,columnChoice:3,bgPower:42,lamp:true,wall:true,day:false};
function applyRoom(){const r={...roomDefaults,...profile.room,columnChoice:getStoredColumns(),wall:true};for(const k of ["woodChoice","wallChoice","lightChoice","lightPower","bgPower","columnChoice"]) document.getElementById(k).value=r[k];document.body.dataset.wood=r.woodChoice; document.body.style.setProperty("--wall-custom",(r.day&&r.wallChoice===roomDefaults.wallChoice)?"#efe8de":r.wallChoice); document.body.style.setProperty("--lamp-custom",r.lightChoice);document.body.style.setProperty("--lamp-strength",r.lightPower/100);document.body.style.setProperty("--backdrop-strength",r.bgPower/100); document.body.classList.toggle("lamp-on",r.lamp);document.body.classList.add("manga-wall-on");document.body.classList.toggle("theme-light",r.day);document.body.classList.toggle("theme-dark",!r.day);document.getElementById("btnLamp").classList.toggle("active",r.lamp);}
function bindRoom(){const sort=document.getElementById("sortSelect");sort.add(new Option("Thứ tự trên kệ","manual"));sort.value="manual";document.querySelectorAll(".mode-btn").forEach(btn=>btn.onclick=()=>{document.body.classList.toggle("mode-edit",btn.dataset.mode==="edit");document.body.classList.toggle("mode-showcase",btn.dataset.mode!=="edit");document.querySelectorAll(".mode-btn").forEach(b=>{b.classList.toggle("active",b===btn);b.setAttribute("aria-pressed",String(b===btn));});renderAll();});document.getElementById("btnMoreMenu").onclick=()=>{const el=document.getElementById("moreDropdown");el.hidden=!el.hidden;};for(const k of ["woodChoice","wallChoice","lightChoice","lightPower","bgPower","columnChoice"]){const el=document.getElementById(k);el.addEventListener("input",()=>{profile.room={...roomDefaults,...profile.room,[k]:el.value};applyRoom();if(k==="columnChoice")renderAll();});el.addEventListener("change",()=>persistAll());}for(const [id,key,cls] of [["btnLamp","lamp","lamp-on"],["btnTheme","day","theme-light"]])document.getElementById(id).addEventListener("click",()=>{profile.room={...roomDefaults,...profile.room,[key]:document.body.classList.contains(cls)};applyRoom();persistAll();});document.getElementById("resetRoom").onclick=()=>{profile.room={...roomDefaults};applyRoom();renderAll();persistAll();};}

// =========================================================
// 6. TIỆN ÍCH BỔ SUNG (v10)
// =========================================================
function buildPayload() {
  return { schemaVersion: 2, lastUpdated: new Date().toISOString().slice(0, 10), profile, books };
}

// Rút gọn ảnh/âm thanh nhúng để xem trước JSON mà không làm đơ trình duyệt
function previewPayload() {
  return JSON.stringify(buildPayload(), (k, v) =>
    typeof v === "string" && v.startsWith("data:") ? `[dữ liệu nhúng ~${Math.round((v.length * 0.75) / 1024)} KB]` : v, 2);
}

function embeddedStats() {
  let bytes = 0, count = 0;
  JSON.stringify(buildPayload(), (k, v) => {
    if (typeof v === "string" && v.startsWith("data:")) { bytes += v.length * 0.75; count++; }
    return v;
  });
  return { bytes, count };
}

function refreshDataModal() {
  const { bytes, count } = embeddedStats();
  document.getElementById("dataStats").textContent = `Ảnh và âm thanh nhúng trong dữ liệu: ${count} tệp, khoảng ${formatMB(bytes)}.`;
  document.getElementById("jsonPreview").value = previewPayload();
  updateBackupInfo();
}

function markBackup() {
  profile.lastExportAt = Date.now();
  persistAll();
  updateBackupInfo();
}

function updateBackupInfo() {
  const last = profile.lastExportAt || 0;
  const days = last ? Math.floor((Date.now() - last) / 864e5) : Infinity;
  const info = document.getElementById("backupInfo");
  if (info) {
    info.textContent = last
      ? `Bản sao lưu gần nhất: ${new Date(last).toLocaleDateString("vi-VN")} (${days === 0 ? "hôm nay" : days + " ngày trước"}).`
      : "Chưa có bản sao lưu nào được tải từ thiết bị này.";
  }
  document.getElementById("btnMoreMenu")?.classList.toggle("needs-backup", !VIEW_ONLY && books.length > 0 && !dirHandle && days > 14);
}

function renderTagChips() {
  const host = document.getElementById("tagChips");
  if (!host) return;
  const counts = new Map();
  for (const b of books) {
    if ((b.roomId || "main") !== activeRoomId()) continue;
    for (const t of [b.format, ...(b.tags || [])]) if (t) counts.set(t, (counts.get(t) || 0) + 1);
  }
  if (currentTag && !counts.has(currentTag)) currentTag = "";
  const list = [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], "vi")).slice(0, 14);
  host.replaceChildren();
  host.hidden = list.length < 2;
  for (const [tag, n] of list) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tag-chip" + (tag === currentTag ? " active" : "");
    chip.setAttribute("aria-pressed", String(tag === currentTag));
    chip.textContent = tag;
    const count = document.createElement("span");
    count.textContent = n;
    chip.append(count);
    chip.onclick = () => { currentTag = currentTag === tag ? "" : tag; renderTagChips(); renderUnifiedBookcase(); };
    host.append(chip);
  }
}

// Đèn hắt theo con trỏ trong từng ngăn (chỉ thiết bị có chuột, tôn trọng "giảm chuyển động")
function bindCursorGlow() {
  if (!matchMedia("(hover: hover)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const root = document.getElementById("mainBookshelfContainer");
  let raf = 0, last = null;
  root.addEventListener("pointermove", (e) => {
    last = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const cubby = last.target.closest?.(".book-cubby");
      if (!cubby) return;
      const r = cubby.getBoundingClientRect();
      cubby.style.setProperty("--mx", last.clientX - r.left + "px");
      cubby.style.setProperty("--my", last.clientY - r.top + "px");
    });
  });
}

// Cân bằng ảnh nền: đo độ sáng một lần cho mỗi bộ, CSS sẽ hạ sáng các nền quá chói (ví dụ nền pastel).
async function scheduleBgLuma() {
  let changed = false;
  for (const b of books) {
    if (!b.background || b.bgLuma != null) continue;
    try { b.bgLuma = await imageLuma(b.background); } catch { b.bgLuma = 0.3; }
    changed = true;
    document.querySelector(`.book-cubby[data-id="${CSS.escape(b.id)}"]`)?.style.setProperty("--bg-luma", b.bgLuma);
  }
  if (changed) persistAll();
}

document.addEventListener("DOMContentLoaded", init);