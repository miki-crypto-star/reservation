import { firebaseConfig, operatorEmailDomain } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  EmailAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  updatePassword
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const app = document.querySelector("#app");
const headerActions = document.querySelector("#headerActions");

const params = new URLSearchParams(location.search);
const publicFacilityId = params.get("facility");
const manageFacilityId = params.get("manage");

const statusLabels = {
  pending: "仮予約",
  confirmed: "予約確定",
  declined: "却下",
  blocked: "休業",
  external: "外部予約"
};

let currentUser = null;
let currentIsPlatformAdmin = false;
let toastTimer;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function yen(value) {
  return `${new Intl.NumberFormat("ja-JP").format(Number(value) || 0)}円`;
}

function value(id) {
  return document.getElementById(id)?.value?.trim() ?? "";
}

function numberValue(id) {
  return Number(value(id));
}

function todayString() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

function addDays(dateString, amount) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function stayDates(checkIn, checkOut) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) return [];
  const dates = [];
  for (let day = checkIn; day < checkOut; day = addDays(day, 1)) {
    dates.push(day);
    if (dates.length > 30) break;
  }
  return dates;
}

function formatDate(dateString) {
  return new Intl.DateTimeFormat("ja-JP", { month: "short", day: "numeric", weekday: "short", timeZone: "UTC" })
    .format(new Date(`${dateString}T00:00:00Z`));
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

function readableError(error) {
  const code = error?.code ?? "";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) return "IDまたはパスワードが違います。";
  if (code.includes("too-many-requests")) return "失敗が続いたため一時的に停止されています。少し時間をおいてください。";
  if (code.includes("weak-password")) return "パスワードは6文字以上にしてください。";
  if (code.includes("requires-recent-login")) return "安全のため、いったんログアウトして再度ログインしてください。";
  if (code.includes("permission-denied")) return "この操作を行う権限がありません。";
  return error?.message || "処理できませんでした。";
}

function loginEmail(operatorId) {
  const normalized = operatorId.toLowerCase().trim();
  if (!/^[a-z0-9._-]{3,30}$/.test(normalized)) {
    throw new Error("IDは半角英数字・ピリオド・ハイフン・アンダーバーで入力してください。");
  }
  return `${normalized}@${operatorEmailDomain}`;
}

function authReady() {
  return new Promise(resolve => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      currentUser = user;
      resolve(user);
    });
  });
}

function setOperatorHeader() {
  if (!currentUser || currentUser.isAnonymous) {
    headerActions.innerHTML = "";
    return;
  }
  const operatorId = currentUser.email?.split("@")[0] || "管理者";
  headerActions.innerHTML = `<button class="btn ghost" id="logoutButton">${escapeHtml(operatorId)}・ログアウト</button>`;
  document.querySelector("#logoutButton").onclick = async () => {
    await signOut(auth);
    location.href = "./";
  };
}

function renderLogin() {
  headerActions.innerHTML = "";
  app.innerHTML = `
    <section class="panel narrow">
      <p class="eyebrow">Facility manager</p>
      <h1>管理者ログイン</h1>
      <p class="muted">発行されたIDとパスワードを入力してください。</p>
      <form id="loginForm">
        <div class="field">
          <label for="operatorId">管理者ID</label>
          <input id="operatorId" autocomplete="username" autocapitalize="none" required>
        </div>
        <div class="field" style="margin-top:14px">
          <label for="operatorPassword">パスワード</label>
          <input id="operatorPassword" type="password" autocomplete="current-password" required>
        </div>
        <button class="btn" type="submit" style="width:100%;margin-top:18px">ログイン</button>
        <p id="loginError" class="error"></p>
      </form>
    </section>`;

  document.querySelector("#loginForm").onsubmit = async event => {
    event.preventDefault();
    const errorBox = document.querySelector("#loginError");
    errorBox.textContent = "";
    try {
      await signInWithEmailAndPassword(auth, loginEmail(value("operatorId")), value("operatorPassword"));
      location.href = "./";
    } catch (error) {
      errorBox.textContent = readableError(error);
    }
  };
}

async function renderDashboard() {
  setOperatorHeader();
  const facilitySource = currentIsPlatformAdmin
    ? collection(db, "facilities")
    : query(collection(db, "facilities"), where("ownerId", "==", currentUser.uid));
  const snapshot = await getDocs(facilitySource);
  const facilities = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));

  app.innerHTML = `
    <section class="panel hero">
      <p class="eyebrow">Owner dashboard</p>
      <h1>施設と予約の管理</h1>
      <p class="muted">施設ごとに料金、空室カレンダー、予約リクエストを管理できます。</p>
    </section>
    <section class="panel">
      <div class="toolbar">
        <div><h2>登録施設</h2><span class="muted small">${facilities.length}件</span></div>
        ${currentIsPlatformAdmin ? `<button class="btn" id="showCreateFacility">契約施設を追加</button>` : ""}
      </div>
      ${currentIsPlatformAdmin ? `<div id="createFacilityBox" class="hidden">
        <h3>新しい施設</h3>
        <div class="grid three">
          <div class="field"><label for="newFacilityName">施設名</label><input id="newFacilityName" maxlength="80"></div>
          <div class="field"><label for="newBasePrice">基本料金（1泊）</label><input id="newBasePrice" type="number" min="0" value="40000"></div>
          <div class="field"><label for="newFacilityOwner">契約事業者のユーザーUID</label><input id="newFacilityOwner" value="${escapeHtml(currentUser.uid)}"><span class="muted small">自分用なら変更不要。他事業者にはFirebaseのUIDを入力します。</span></div>
        </div>
        <div class="button-row"><button class="btn" id="createFacility">登録する</button><button class="btn secondary" id="cancelCreate">キャンセル</button></div>
        <p id="createError" class="error"></p>
      </div>` : ""}
      <div class="facility-list">
        ${facilities.length ? facilities.map(facility => {
          const canManage = facility.ownerId === currentUser.uid;
          return `<article class="facility-card">
            <div class="split">
              <h3>${escapeHtml(facility.name)}</h3>
              <span class="status-pill ${facility.published ? "live" : ""}">${facility.published ? "公開中" : "非公開"}</span>
            </div>
            <p class="muted small">基本料金 ${yen(facility.basePrice)}／泊・上限${facility.maxGuests || 1}名${currentIsPlatformAdmin ? `／契約者UID：${escapeHtml(facility.ownerId)}` : ""}</p>
            ${canManage
              ? `<a class="btn" href="?manage=${encodeURIComponent(facility.id)}">管理画面を開く</a>`
              : `<span class="muted small">契約先の施設です。予約情報と個人情報は契約事業者だけが確認できます。</span>`}
          </article>`;
        }).join("") : `<p class="muted">まだ施設がありません。「施設を追加」から最初の施設を登録してください。</p>`}
      </div>
    </section>
    <section class="panel">
      <h2>アカウント設定</h2>
      <p class="muted small">ログイン中にパスワードを変更できます。</p>
      <button class="btn secondary" id="showPasswordChange">パスワードを変更</button>
      <div id="passwordBox" class="hidden" style="margin-top:16px">
        <div class="grid three">
          <div class="field"><label for="currentPassword">現在のパスワード</label><input id="currentPassword" type="password"></div>
          <div class="field"><label for="newPassword">新しいパスワード</label><input id="newPassword" type="password"></div>
          <div class="field"><label for="confirmPassword">新しいパスワード（確認）</label><input id="confirmPassword" type="password"></div>
        </div>
        <button class="btn" id="changePassword" style="margin-top:14px">変更する</button>
        <p id="passwordError" class="error"></p>
      </div>
    </section>`;

  if (currentIsPlatformAdmin) {
    const createBox = document.querySelector("#createFacilityBox");
    document.querySelector("#showCreateFacility").onclick = () => createBox.classList.remove("hidden");
    document.querySelector("#cancelCreate").onclick = () => createBox.classList.add("hidden");
    document.querySelector("#createFacility").onclick = createFacility;
  }
  document.querySelector("#showPasswordChange").onclick = () => document.querySelector("#passwordBox").classList.toggle("hidden");
  document.querySelector("#changePassword").onclick = changeOperatorPassword;
}

async function createFacility() {
  const errorBox = document.querySelector("#createError");
  errorBox.textContent = "";
  try {
    const name = value("newFacilityName");
    const basePrice = numberValue("newBasePrice");
    if (!name) throw new Error("施設名を入力してください。");
    if (!Number.isInteger(basePrice) || basePrice < 0) throw new Error("基本料金を正しく入力してください。");
    const ref = await addDoc(collection(db, "facilities"), {
      ownerId: value("newFacilityOwner"),
      name,
      basePrice,
      includedGuests: 4,
      extraGuestPrice: 5000,
      maxGuests: 7,
      minNights: 2,
      discountFromNights: 3,
      discountMode: "percent",
      discountValue: 10,
      saturdaySurcharge: 0,
      sundaySurcharge: 0,
      holidaySurcharge: 0,
      specialDateSurcharges: [],
      published: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    location.href = `?manage=${encodeURIComponent(ref.id)}`;
  } catch (error) {
    errorBox.textContent = readableError(error);
  }
}

async function changeOperatorPassword() {
  const errorBox = document.querySelector("#passwordError");
  errorBox.textContent = "";
  try {
    const currentPassword = value("currentPassword");
    const nextPassword = value("newPassword");
    if (nextPassword.length < 6) throw new Error("新しいパスワードは6文字以上にしてください。");
    if (nextPassword !== value("confirmPassword")) throw new Error("新しいパスワードが一致しません。");
    const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, nextPassword);
    document.querySelector("#passwordBox").classList.add("hidden");
    showToast("パスワードを変更しました。");
  } catch (error) {
    errorBox.textContent = readableError(error);
  }
}

function facilitySettingsForm(facility) {
  const specialDates = Array.isArray(facility.specialDateSurcharges) ? facility.specialDateSurcharges : [];
  return `
    <div class="grid three">
      <div class="field full"><label for="facilityName">施設名</label><input id="facilityName" maxlength="80" value="${escapeHtml(facility.name)}"></div>
      <div class="field"><label for="basePrice">基本料金（1泊）</label><input id="basePrice" type="number" min="0" value="${facility.basePrice ?? 0}"></div>
      <div class="field"><label for="includedGuests">基本料金に含む人数</label><input id="includedGuests" type="number" min="1" value="${facility.includedGuests ?? 1}"></div>
      <div class="field"><label for="extraGuestPrice">追加1人・1泊あたり</label><input id="extraGuestPrice" type="number" min="0" value="${facility.extraGuestPrice ?? 0}"></div>
      <div class="field"><label for="maxGuests">上限人数</label><input id="maxGuests" type="number" min="1" value="${facility.maxGuests ?? 1}"></div>
      <div class="field"><label for="minNights">最低宿泊日数</label><input id="minNights" type="number" min="1" value="${facility.minNights ?? 1}"></div>
      <div class="field"><label for="discountFromNights">連泊割引を始める泊数（0で無効）</label><input id="discountFromNights" type="number" min="0" value="${facility.discountFromNights ?? 0}"></div>
      <div class="field"><label for="discountMode">割引方法</label><select id="discountMode"><option value="percent" ${facility.discountMode === "percent" ? "selected" : ""}>合計から％割引</option><option value="amount" ${facility.discountMode === "amount" ? "selected" : ""}>合計から定額割引</option></select></div>
      <div class="field"><label for="discountValue">割引率（％）または割引額（円）</label><input id="discountValue" type="number" min="0" value="${facility.discountValue ?? 0}"></div>
    </div>
    <h3 style="margin-top:24px">曜日・祝日の割増料金</h3>
    <p class="muted small">宿泊する1泊ごとに加算します。0円で割増なしになります。</p>
    <div class="grid three">
      <div class="field"><label for="saturdaySurcharge">土曜日（1泊の割増額）</label><input id="saturdaySurcharge" type="number" min="0" value="${facility.saturdaySurcharge ?? 0}"></div>
      <div class="field"><label for="sundaySurcharge">日曜日（1泊の割増額）</label><input id="sundaySurcharge" type="number" min="0" value="${facility.sundaySurcharge ?? 0}"></div>
      <div class="field"><label for="holidaySurcharge">日本の祝日（1泊の割増額）</label><input id="holidaySurcharge" type="number" min="0" value="${facility.holidaySurcharge ?? 0}"></div>
    </div>
    <h3 style="margin-top:24px">特定日の割増料金</h3>
    <p class="muted small">年末年始やイベント日を登録します。土日祝と重なった場合は、特定日の金額を優先します。</p>
    <div id="specialDateRows">${specialDates.map(item => specialDateRow(item.date, item.amount)).join("")}</div>
    <button class="btn secondary" type="button" id="addSpecialDate">特定日を追加</button>
    <div class="button-row">
      <label style="display:flex;align-items:center;gap:8px;margin:0"><input id="published" type="checkbox" style="width:auto" ${facility.published ? "checked" : ""}> お客さん用予約ページを公開する</label>
      <button class="btn" id="saveFacility">設定を保存</button>
    </div>
    <p id="settingsError" class="error"></p>`;
}

function specialDateRow(date = "", amount = 0) {
  return `<div class="grid three special-date-row" style="margin-bottom:10px">
    <div class="field"><label>日付</label><input class="special-date" type="date" value="${escapeHtml(date)}"></div>
    <div class="field"><label>1泊の割増額</label><input class="special-amount" type="number" min="0" value="${Number(amount) || 0}"></div>
    <div class="field" style="justify-content:flex-end"><button class="btn danger remove-special-date" type="button">削除</button></div>
  </div>`;
}

function bindSpecialDateControls() {
  const host = document.querySelector("#specialDateRows");
  const bindRemoveButtons = () => {
    host.querySelectorAll(".remove-special-date").forEach(button => {
      button.onclick = () => button.closest(".special-date-row").remove();
    });
  };
  document.querySelector("#addSpecialDate").onclick = () => {
    host.insertAdjacentHTML("beforeend", specialDateRow());
    bindRemoveButtons();
  };
  bindRemoveButtons();
}

async function renderFacilityManager(facilityId) {
  setOperatorHeader();
  const facilityRef = doc(db, "facilities", facilityId);
  const facilitySnap = await getDoc(facilityRef);
  if (!facilitySnap.exists() || facilitySnap.data().ownerId !== currentUser.uid) {
    app.innerHTML = `<section class="panel"><h1>この施設は管理できません</h1><p class="muted">予約情報と個人情報は、契約事業者だけが確認できます。</p><a href="./">管理画面へ戻る</a></section>`;
    return;
  }
  const facility = { id: facilitySnap.id, ...facilitySnap.data() };
  const publicUrl = `${location.origin}${location.pathname}?facility=${encodeURIComponent(facility.id)}`;
  const now = new Date();

  app.innerHTML = `
    <section class="panel">
      <div class="toolbar">
        <div><p class="eyebrow">Facility management</p><h1>${escapeHtml(facility.name)}</h1></div>
        <a class="btn secondary" href="./">施設一覧へ戻る</a>
      </div>
    </section>
    <section class="panel" id="bookingPanel">
      <div class="toolbar">
        <h2>予約リクエスト</h2>
        <span id="pendingBookingCount" class="status-pill hidden" style="background:var(--pending);color:#4b3500;font-weight:800"></span>
      </div>
      <div id="bookingList" class="muted">読み込み中です…</div>
      <button class="btn secondary hidden" id="toggleHandledBookings" type="button"></button>
      <div id="handledBookingsBox" class="hidden" style="margin-top:16px">
        <div class="toolbar">
          <h3>対応済み履歴</h3>
          <label style="display:flex;align-items:center;gap:7px;margin:0"><input id="selectAllHandled" type="checkbox" style="width:auto"> 表示中を全選択</label>
        </div>
        <div class="button-row">
          <button class="btn secondary small-btn" id="printSelectedBookings" type="button">選択分を一括印刷</button>
          <button class="btn secondary small-btn" id="exportSelectedBookings" type="button">選択分をCSV保存</button>
          <button class="btn danger small-btn" id="deleteSelectedBookings" type="button">選択分を一括削除</button>
        </div>
        <div id="handledBookingList"></div>
      </div>
    </section>
    <section class="panel">
      <div class="toolbar">
        <div><h2>予約カレンダー</h2><div class="status-legend"><span class="legend-item"><i class="legend-dot" style="background:var(--pending)"></i>仮予約</span><span class="legend-item"><i class="legend-dot" style="background:var(--confirmed)"></i>確定</span><span class="legend-item"><i class="legend-dot" style="background:var(--external)"></i>外部予約</span><span class="legend-item"><i class="legend-dot" style="background:var(--blocked)"></i>休業</span></div></div>
        <div class="button-row"><button class="btn secondary small-btn" id="previousMonth">前月</button><strong id="calendarTitle"></strong><button class="btn secondary small-btn" id="nextMonth">翌月</button></div>
      </div>
      <div id="ownerCalendar"></div>
      <h3>外部予約・休業日の登録</h3>
      <div class="grid three">
        <div class="field"><label for="blockStart">開始日</label><input id="blockStart" type="date"></div>
        <div class="field"><label for="blockEnd">終了日（宿泊する最終日）</label><input id="blockEnd" type="date"></div>
        <div class="field"><label for="blockType">種類</label><select id="blockType"><option value="external">外部予約</option><option value="blocked">休業</option></select></div>
      </div>
      <div class="button-row"><button class="btn" id="saveBlock">受付停止にする</button><button class="btn secondary" id="releaseBlock">受付停止を解除する</button></div>
      <p id="calendarError" class="error"></p>
    </section>
    <section class="panel">
      <h2>予約ページのURL・QRコード</h2>
      <div class="split" style="align-items:flex-start">
        <div style="flex:1;min-width:240px"><div class="url-box" id="publicUrl">${escapeHtml(publicUrl)}</div><div class="button-row"><button class="btn secondary" id="copyUrl">URLをコピー</button><a class="btn secondary" href="${escapeHtml(publicUrl)}" target="_blank" rel="noopener">予約ページを確認</a></div></div>
        <div id="qrCode" class="qr-wrap"></div>
      </div>
    </section>
    <section class="panel">
      <div class="toolbar">
        <div><h2>料金・受付設定</h2><p class="muted small">料金、人数、割引、公開状態を変更します。</p></div>
        <button class="btn secondary" id="toggleFacilitySettings" type="button">設定を開く</button>
      </div>
      <div id="facilitySettingsBox" class="hidden">
        ${facilitySettingsForm(facility)}
      </div>
    </section>
    `;

  const settingsBox = document.querySelector("#facilitySettingsBox");
  const settingsToggle = document.querySelector("#toggleFacilitySettings");
  settingsToggle.onclick = () => {
    const opening = settingsBox.classList.contains("hidden");
    settingsBox.classList.toggle("hidden");
    settingsToggle.textContent = opening ? "設定を閉じる" : "設定を開く";
  };
  document.querySelector("#saveFacility").onclick = () => saveFacilitySettings(facilityRef);
  bindSpecialDateControls();
  document.querySelector("#copyUrl").onclick = async () => {
    await navigator.clipboard.writeText(publicUrl);
    showToast("予約ページのURLをコピーしました。");
  };
  new QRCode(document.querySelector("#qrCode"), { text: publicUrl, width: 160, height: 160 });

  let calendarDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const refreshCalendar = async () => {
    await loadOwnerCalendar(facility.id, calendarDate);
  };
  document.querySelector("#previousMonth").onclick = async () => {
    calendarDate.setUTCMonth(calendarDate.getUTCMonth() - 1);
    await refreshCalendar();
  };
  document.querySelector("#nextMonth").onclick = async () => {
    calendarDate.setUTCMonth(calendarDate.getUTCMonth() + 1);
    await refreshCalendar();
  };
  document.querySelector("#saveBlock").onclick = async () => {
    await saveBlockedDates(facility.id, false);
    await refreshCalendar();
  };
  document.querySelector("#releaseBlock").onclick = async () => {
    await saveBlockedDates(facility.id, true);
    await refreshCalendar();
  };
  await Promise.all([refreshCalendar(), loadBookings(facility)]);
}

async function saveFacilitySettings(facilityRef) {
  const errorBox = document.querySelector("#settingsError");
  errorBox.textContent = "";
  try {
    const specialDateSurcharges = [...document.querySelectorAll(".special-date-row")].map(row => ({
      date: row.querySelector(".special-date").value,
      amount: Number(row.querySelector(".special-amount").value)
    }));
    const settings = {
      name: value("facilityName"),
      basePrice: numberValue("basePrice"),
      includedGuests: numberValue("includedGuests"),
      extraGuestPrice: numberValue("extraGuestPrice"),
      maxGuests: numberValue("maxGuests"),
      minNights: numberValue("minNights"),
      discountFromNights: numberValue("discountFromNights"),
      discountMode: value("discountMode"),
      discountValue: numberValue("discountValue"),
      saturdaySurcharge: numberValue("saturdaySurcharge"),
      sundaySurcharge: numberValue("sundaySurcharge"),
      holidaySurcharge: numberValue("holidaySurcharge"),
      specialDateSurcharges,
      published: document.querySelector("#published").checked,
      updatedAt: serverTimestamp()
    };
    if (!settings.name) throw new Error("施設名を入力してください。");
    for (const key of ["basePrice", "extraGuestPrice", "discountFromNights", "discountValue", "saturdaySurcharge", "sundaySurcharge", "holidaySurcharge"]) {
      if (!Number.isInteger(settings[key]) || settings[key] < 0) throw new Error("料金と割引の数値を確認してください。");
    }
    if (specialDateSurcharges.some(item => !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !Number.isInteger(item.amount) || item.amount < 0)) {
      throw new Error("特定日の日付と割増額を確認してください。");
    }
    if (new Set(specialDateSurcharges.map(item => item.date)).size !== specialDateSurcharges.length) {
      throw new Error("同じ特定日が重複しています。");
    }
    if (settings.includedGuests < 1 || settings.maxGuests < settings.includedGuests || settings.minNights < 1) {
      throw new Error("人数と最低宿泊日数を確認してください。");
    }
    if (settings.discountMode === "percent" && settings.discountValue > 100) throw new Error("割引率は100％以下にしてください。");
    await updateDoc(facilityRef, settings);
    showToast("施設設定を保存しました。");
  } catch (error) {
    errorBox.textContent = readableError(error);
  }
}

async function calendarMapForMonth(facilityId, monthDate) {
  const year = monthDate.getUTCFullYear();
  const month = monthDate.getUTCMonth();
  const first = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  const calendarQuery = query(
    collection(db, "facilities", facilityId, "calendar"),
    where(documentId(), ">=", first),
    where(documentId(), "<=", last)
  );
  const snapshot = await getDocs(calendarQuery);
  return new Map(snapshot.docs.map(item => [item.id, item.data()]));
}

function renderMonthCalendar(monthDate, calendarMap) {
  const year = monthDate.getUTCFullYear();
  const month = monthDate.getUTCMonth();
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = [];
  for (let index = 0; index < firstWeekday; index += 1) cells.push(`<div class="day outside"></div>`);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateString = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const status = calendarMap.get(dateString)?.status;
    cells.push(`<div class="day ${status || ""} ${dateString === todayString() ? "today" : ""}"><span class="date">${day}</span><span class="day-status">${status ? statusLabels[status] : "空室"}</span></div>`);
  }
  return `<div class="calendar-head"><span>日</span><span>月</span><span>火</span><span>水</span><span>木</span><span>金</span><span>土</span></div><div class="calendar-grid">${cells.join("")}</div>`;
}

function renderPublicMonthCalendar(monthDate, calendarMap, checkIn = "", checkOut = "") {
  const year = monthDate.getUTCFullYear();
  const month = monthDate.getUTCMonth();
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = Array(firstWeekday).fill('<div class="day outside" aria-hidden="true"></div>');
  for (let day = 1; day <= lastDay; day += 1) {
    const dateString = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const status = calendarMap.get(dateString)?.status;
    const isPast = dateString < todayString();
    const selectionClass = dateString === checkIn
      ? "selection-start"
      : dateString === checkOut
        ? "selection-end"
        : checkIn && checkOut && dateString > checkIn && dateString < checkOut
          ? "selection-range"
          : "";
    const classes = ["day", status || "", isPast ? "past" : "", dateString === todayString() ? "today" : "", selectionClass]
      .filter(Boolean).join(" ");
    const label = selectionClass === "selection-start"
      ? "チェックイン"
      : selectionClass === "selection-end"
        ? "チェックアウト"
        : status ? statusLabels[status] : "空室";
    cells.push(`<button type="button" class="${classes}" data-date="${dateString}" ${isPast ? "disabled" : ""}><span class="date">${day}</span><span class="day-status">${label}</span></button>`);
  }
  return `<div class="calendar-head"><span>日</span><span>月</span><span>火</span><span>水</span><span>木</span><span>金</span><span>土</span></div><div class="calendar-grid">${cells.join("")}</div>`;
}

async function loadOwnerCalendar(facilityId, monthDate) {
  document.querySelector("#calendarTitle").textContent = `${monthDate.getUTCFullYear()}年${monthDate.getUTCMonth() + 1}月`;
  const calendarMap = await calendarMapForMonth(facilityId, monthDate);
  document.querySelector("#ownerCalendar").innerHTML = renderMonthCalendar(monthDate, calendarMap);
}

async function saveBlockedDates(facilityId, release) {
  const errorBox = document.querySelector("#calendarError");
  errorBox.textContent = "";
  try {
    const start = value("blockStart");
    const end = value("blockEnd");
    const dates = stayDates(start, addDays(end, 1));
    if (!start || !end || !dates.length || dates.length > 60) throw new Error("開始日と終了日を確認してください（最大60日）。");
    const refs = dates.map(day => doc(db, "facilities", facilityId, "calendar", day));
    const snapshots = await Promise.all(refs.map(ref => getDoc(ref)));
    if (!release && snapshots.some(snapshot => snapshot.exists())) throw new Error("選択期間に、すでに予約または受付停止の日があります。");
    if (release && snapshots.some(snapshot => snapshot.exists() && !["blocked", "external"].includes(snapshot.data().status))) {
      throw new Error("仮予約または確定予約は、この操作では解除できません。");
    }
    const batch = writeBatch(db);
    refs.forEach((ref, index) => {
      if (release) {
        if (snapshots[index].exists()) batch.delete(ref);
      } else {
        batch.set(ref, { status: value("blockType") });
      }
    });
    await batch.commit();
    showToast(release ? "受付停止を解除しました。" : "受付停止を登録しました。");
  } catch (error) {
    errorBox.textContent = readableError(error);
  }
}

async function loadBookings(facility) {
  const host = document.querySelector("#bookingList");
  const handledHost = document.querySelector("#handledBookingList");
  const handledBox = document.querySelector("#handledBookingsBox");
  const handledToggle = document.querySelector("#toggleHandledBookings");
  const countBadge = document.querySelector("#pendingBookingCount");
  const bookingQuery = query(collection(db, "facilities", facility.id, "bookings"), orderBy("createdAt", "desc"), limit(100));
  const snapshot = await getDocs(bookingQuery);
  const pendingBookings = snapshot.docs.filter(item => item.data().status === "pending");
  const handledBookings = snapshot.docs.filter(item => item.data().status !== "pending");
  const pendingCount = pendingBookings.length;
  if (pendingCount > 0) {
    countBadge.textContent = `未対応 ${pendingCount}件`;
    countBadge.classList.remove("hidden");
  } else {
    countBadge.classList.add("hidden");
  }
  const bookingMarkup = item => {
    const booking = item.data();
    const canDeleteHistory = booking.status === "declined" || (booking.status === "confirmed" && booking.checkOut <= todayString());
    return `<article class="booking">
      <div class="split"><strong>${escapeHtml(booking.checkIn)}〜${escapeHtml(booking.checkOut)}・${booking.guests}名</strong><div style="display:flex;align-items:center;gap:10px">${booking.status !== "pending" ? `<label style="display:flex;align-items:center;gap:6px;margin:0"><input class="handled-booking-select" type="checkbox" data-booking-id="${item.id}" style="width:auto"> 選択</label>` : ""}<span class="status-pill">${statusLabels[booking.status] || escapeHtml(booking.status)}</span></div></div>
      <p>代表者：${escapeHtml(booking.name)}<br>メール：${escapeHtml(booking.email || booking.contact || "未登録")}${booking.phone ? `<br>電話：${escapeHtml(booking.phone)}` : ""}</p>
      <p class="muted small">料金目安：${yen(booking.total)}／受付番号：${escapeHtml(item.id)}</p>
      <div class="button-row">
        ${booking.status === "pending" ? `<button class="btn secondary small-btn" data-print-booking="${item.id}">印刷</button>` : ""}
        ${booking.status === "pending" ? `<button class="btn small-btn" data-booking="${item.id}" data-action="confirmed">予約確定</button><button class="btn danger small-btn" data-booking="${item.id}" data-action="declined">却下・仮押さえ解除</button>` : ""}
      </div>
      ${booking.status === "confirmed" && !canDeleteHistory ? `<p class="muted small">確定予約はチェックアウト後に削除できます。</p>` : ""}
    </article>`;
  };

  if (!pendingBookings.length) {
    host.innerHTML = `<p class="muted">未対応の予約リクエストはありません。</p>`;
  } else {
    host.innerHTML = pendingBookings.map(bookingMarkup).join("");
  }

  if (!handledBookings.length) {
    handledToggle.classList.add("hidden");
    handledBox.classList.add("hidden");
  } else {
    handledHost.innerHTML = handledBookings.map(bookingMarkup).join("");
    handledToggle.textContent = `対応済み履歴を開く（${handledBookings.length}件）`;
    handledToggle.classList.remove("hidden");
    handledBox.classList.add("hidden");
    handledToggle.onclick = () => {
      const opening = handledBox.classList.contains("hidden");
      handledBox.classList.toggle("hidden");
      handledToggle.textContent = opening
        ? `対応済み履歴を閉じる（${handledBookings.length}件）`
        : `対応済み履歴を開く（${handledBookings.length}件）`;
    };
    const selectedItems = () => handledBookings.filter(item =>
      handledHost.querySelector(`.handled-booking-select[data-booking-id="${item.id}"]`)?.checked
    );
    const selectAll = document.querySelector("#selectAllHandled");
    selectAll.checked = false;
    selectAll.onchange = () => {
      handledHost.querySelectorAll(".handled-booking-select").forEach(input => { input.checked = selectAll.checked; });
    };
    document.querySelector("#printSelectedBookings").onclick = () => {
      const selected = selectedItems();
      if (!selected.length) return showToast("印刷する履歴を選択してください。");
      printBookings(facility, selected.map(item => ({ id: item.id, booking: item.data() })));
    };
    document.querySelector("#exportSelectedBookings").onclick = () => {
      const selected = selectedItems();
      if (!selected.length) return showToast("CSV保存する履歴を選択してください。");
      exportBookingsCsv(facility, selected.map(item => ({ id: item.id, booking: item.data() })));
    };
    document.querySelector("#deleteSelectedBookings").onclick = async () => {
      const selected = selectedItems();
      if (!selected.length) return showToast("削除する履歴を選択してください。");
      try {
        await deleteBookingHistories(facility.id, selected.map(item => ({ id: item.id, booking: item.data() })));
        await Promise.all([loadBookings(facility), loadOwnerCalendar(facility.id, new Date())]);
      } catch (error) {
        showToast(readableError(error));
      }
    };
  }

  if (snapshot.empty) {
    host.innerHTML = `<p class="muted">予約リクエストはまだありません。</p>`;
    return;
  }

  host.querySelectorAll("button[data-booking]").forEach(button => {
    button.onclick = async () => {
      await updateBookingStatus(facility.id, button.dataset.booking, button.dataset.action);
      await Promise.all([loadBookings(facility), loadOwnerCalendar(facility.id, new Date())]);
    };
  });

  document.querySelectorAll("button[data-print-booking]").forEach(button => {
    button.onclick = () => {
      const item = snapshot.docs.find(docItem => docItem.id === button.dataset.printBooking);
      if (item) printBooking(facility, item.id, item.data());
    };
  });

}

function printBooking(facility, bookingId, booking) {
  printBookings(facility, [{ id: bookingId, booking }]);
}

function printBookings(facility, entries) {
  const printWindow = window.open("", "_blank", "width=760,height=720");
  if (!printWindow) {
    showToast("印刷画面を開けませんでした。ポップアップを許可してください。");
    return;
  }
  const records = entries.map(({ id, booking }) => `<section class="record">
    <h1>${escapeHtml(facility.name)}　予約記録</h1>
    <table>
      <tr><th>受付番号</th><td>${escapeHtml(id)}</td></tr>
      <tr><th>状態</th><td>${escapeHtml(statusLabels[booking.status] || booking.status)}</td></tr>
      <tr><th>チェックイン</th><td>${escapeHtml(booking.checkIn)}</td></tr>
      <tr><th>チェックアウト</th><td>${escapeHtml(booking.checkOut)}</td></tr>
      <tr><th>宿泊人数</th><td>${Number(booking.guests) || 0}名</td></tr>
      <tr><th>料金目安</th><td>${yen(booking.total)}</td></tr>
      <tr><th>代表者名</th><td>${escapeHtml(booking.name)}</td></tr>
      <tr><th>メールアドレス</th><td>${escapeHtml(booking.email || booking.contact || "未登録")}</td></tr>
      <tr><th>電話番号</th><td>${escapeHtml(booking.phone || "未登録")}</td></tr>
    </table>
  </section>`).join("");
  printWindow.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>予約記録</title><style>body{font-family:sans-serif;padding:32px;color:#182827}h1{font-size:24px;border-bottom:2px solid #245d5c;padding-bottom:12px}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{border:1px solid #aaa;padding:10px;text-align:left}th{width:28%;background:#f1f6f5}.record{page-break-after:always}.record:last-of-type{page-break-after:auto}.note{margin-top:24px;color:#566}</style></head><body>
    ${records}
    <p class="note">この書類には個人情報が含まれます。保管・廃棄には十分注意してください。</p>
    <script>window.onload=()=>window.print();<\/script>
  </body></html>`);
  printWindow.document.close();
}

function exportBookingsCsv(facility, entries) {
  const csvValue = input => `"${String(input ?? "").replaceAll('"', '""')}"`;
  const rows = [["受付番号", "状態", "チェックイン", "チェックアウト", "宿泊人数", "料金目安", "代表者名", "メールアドレス", "電話番号"]];
  entries.forEach(({ id, booking }) => rows.push([
    id,
    statusLabels[booking.status] || booking.status,
    booking.checkIn,
    booking.checkOut,
    booking.guests,
    booking.total,
    booking.name,
    booking.email || booking.contact || "",
    booking.phone || ""
  ]));
  const csv = `\uFEFF${rows.map(row => row.map(csvValue).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${facility.name.replace(/[\\/:*?"<>|]/g, "_")}_予約履歴_${todayString()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  showToast("CSVを保存しました。");
}

async function deleteBookingDocument(facilityId, bookingId, booking) {
  const bookingRef = doc(db, "facilities", facilityId, "bookings", bookingId);
  const calendarRefs = (booking.dates || []).map(day => doc(db, "facilities", facilityId, "calendar", day));
  const calendarSnaps = await Promise.all(calendarRefs.map(ref => getDoc(ref)));
  const batch = writeBatch(db);
  batch.delete(bookingRef);
  calendarRefs.forEach((ref, index) => {
    if (calendarSnaps[index].exists() && calendarSnaps[index].data().bookingId === bookingId) batch.delete(ref);
  });
  await batch.commit();
}

async function deleteBookingHistories(facilityId, entries) {
  if (entries.some(({ booking }) => booking.status === "pending")) throw new Error("未対応の予約は削除できません。");
  if (entries.some(({ booking }) => booking.status === "confirmed" && booking.checkOut > todayString())) {
    throw new Error("チェックアウト前の確定予約が含まれているため削除できません。");
  }
  if (!window.confirm(`選択した${entries.length}件の予約履歴を削除します。名前と連絡先も削除され、元に戻せません。よろしいですか？`)) return;
  for (const { id, booking } of entries) await deleteBookingDocument(facilityId, id, booking);
  showToast(`${entries.length}件の予約履歴を削除しました。`);
}

async function updateBookingStatus(facilityId, bookingId, nextStatus) {
  const bookingRef = doc(db, "facilities", facilityId, "bookings", bookingId);
  const bookingSnap = await getDoc(bookingRef);
  if (!bookingSnap.exists()) return;
  const booking = bookingSnap.data();
  const batch = writeBatch(db);
  batch.update(bookingRef, { status: nextStatus, updatedAt: serverTimestamp() });
  for (const dateString of booking.dates || []) {
    const calendarRef = doc(db, "facilities", facilityId, "calendar", dateString);
    if (nextStatus === "confirmed") batch.update(calendarRef, { status: "confirmed" });
    else batch.delete(calendarRef);
  }
  await batch.commit();
  showToast(nextStatus === "confirmed" ? "予約を確定しました。お客さんへ連絡してください。" : "予約を却下し、仮押さえを解除しました。");
}

function nthWeekdayOfMonth(year, month, weekday, nth) {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((7 + weekday - firstWeekday) % 7) + (nth - 1) * 7;
}

function japaneseHolidaySet(year) {
  const holidays = new Set();
  const add = (month, day) => holidays.add(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
  add(1, 1);
  add(1, nthWeekdayOfMonth(year, 1, 1, 2));
  add(2, 11);
  if (year >= 2020) add(2, 23);
  add(3, Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)));
  add(4, 29);
  add(5, 3);
  add(5, 4);
  add(5, 5);
  add(7, nthWeekdayOfMonth(year, 7, 1, 3));
  add(8, 11);
  add(9, nthWeekdayOfMonth(year, 9, 1, 3));
  add(9, Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)));
  add(10, nthWeekdayOfMonth(year, 10, 1, 2));
  add(11, 3);
  add(11, 23);

  const ordered = [...holidays].sort();
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const between = addDays(ordered[index], 1);
    if (addDays(between, 1) === ordered[index + 1] && new Date(`${between}T00:00:00Z`).getUTCDay() !== 0) holidays.add(between);
  }
  for (const holiday of [...holidays].sort()) {
    if (new Date(`${holiday}T00:00:00Z`).getUTCDay() !== 0) continue;
    let substitute = addDays(holiday, 1);
    while (holidays.has(substitute)) substitute = addDays(substitute, 1);
    holidays.add(substitute);
  }
  return holidays;
}

function surchargeForDate(facility, dateString, holidayCache) {
  const special = (Array.isArray(facility.specialDateSurcharges) ? facility.specialDateSurcharges : [])
    .find(item => item.date === dateString);
  if (special) return { amount: Number(special.amount) || 0, type: "特定日" };
  const year = Number(dateString.slice(0, 4));
  if (!holidayCache.has(year)) holidayCache.set(year, japaneseHolidaySet(year));
  if (holidayCache.get(year).has(dateString)) return { amount: Number(facility.holidaySurcharge) || 0, type: "祝日" };
  const weekday = new Date(`${dateString}T00:00:00Z`).getUTCDay();
  if (weekday === 6) return { amount: Number(facility.saturdaySurcharge) || 0, type: "土曜" };
  if (weekday === 0) return { amount: Number(facility.sundaySurcharge) || 0, type: "日曜" };
  return { amount: 0, type: "" };
}

function calculatePrice(facility, guests, dates) {
  const extraGuests = Math.max(0, guests - Number(facility.includedGuests));
  const nightly = Number(facility.basePrice) + extraGuests * Number(facility.extraGuestPrice);
  const holidayCache = new Map();
  const surchargeDetails = dates.map(date => ({ date, ...surchargeForDate(facility, date, holidayCache) })).filter(item => item.amount > 0);
  const surchargeTotal = surchargeDetails.reduce((sum, item) => sum + item.amount, 0);
  const subtotal = nightly * dates.length + surchargeTotal;
  let discount = 0;
  if (Number(facility.discountFromNights) > 0 && dates.length >= Number(facility.discountFromNights)) {
    discount = facility.discountMode === "amount"
      ? Math.min(subtotal, Number(facility.discountValue))
      : Math.round(subtotal * Number(facility.discountValue) / 100);
  }
  return { nightly, surchargeTotal, surchargeDetails, subtotal, discount, total: subtotal - discount };
}

async function renderPublicFacility(facilityId) {
  headerActions.innerHTML = "";
  const facilityRef = doc(db, "facilities", facilityId);
  const snapshot = await getDoc(facilityRef);
  if (!snapshot.exists() || snapshot.data().published !== true) {
    app.innerHTML = `<section class="panel narrow"><h1>予約ページは非公開です</h1><p class="muted">施設管理者へお問い合わせください。</p></section>`;
    return;
  }
  const facility = { id: snapshot.id, ...snapshot.data() };
  const now = new Date();
  let publicMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let calculated = null;

  app.innerHTML = `
    <section class="panel hero">
      <p class="eyebrow">Booking request</p>
      <h1>${escapeHtml(facility.name)}</h1>
      <p class="muted">空室を確認し、宿泊日と人数から料金を計算できます。</p>
    </section>
    <section class="panel">
      <div class="toolbar"><h2>空室カレンダー</h2><div class="button-row"><button class="btn secondary small-btn" id="publicPreviousMonth">前月</button><strong id="publicCalendarTitle"></strong><button class="btn secondary small-btn" id="publicNextMonth">翌月</button></div></div>
      <div id="publicCalendar"></div>
      <p class="muted small">空室日を2回タップして、チェックイン日とチェックアウト日を選びます。外部予約サイトの状況により、リクエスト後にお断りする場合があります。</p>
    </section>
    <section class="panel">
      <h2>料金を確認する</h2>
      <div class="grid three">
        <div class="field"><label for="checkIn">チェックイン</label><input id="checkIn" type="date" min="${todayString()}"></div>
        <div class="field"><label for="checkOut">チェックアウト</label><input id="checkOut" type="date" min="${addDays(todayString(), 1)}"></div>
        <div class="field"><label for="guestCount">宿泊人数</label><input id="guestCount" type="number" min="1" max="${facility.maxGuests}" value="2"></div>
      </div>
      <button class="btn" id="calculatePrice" style="margin-top:16px">料金を計算する</button>
      <div id="priceResult" class="price-box hidden"></div>
      <div id="requestForm" class="hidden">
        <h3>予約リクエストを送る</h3>
        <div class="grid">
          <div class="field"><label for="guestName">代表者名 / Guest name</label><input id="guestName" maxlength="80" autocomplete="name"></div>
          <div class="field"><label for="guestEmail">メールアドレス / Email（必須）</label><input id="guestEmail" type="email" maxlength="120" autocomplete="email" required></div>
          <div class="field"><label for="guestPhone">電話番号 / Phone（任意）</label><input id="guestPhone" type="tel" maxlength="40" autocomplete="tel" placeholder="海外番号は国番号から入力 例：+1 555 123 4567"></div>
        </div>
        <p class="muted small">入力する個人情報は名前、メールアドレス、任意の電話番号だけです。予約確認の連絡にのみ使用します。</p>
        <button class="btn" id="submitRequest">予約リクエストを送信</button>
      </div>
      <p id="publicError" class="error"></p>
    </section>`;

  const refreshPublicCalendar = async () => {
    document.querySelector("#publicCalendarTitle").textContent = `${publicMonth.getUTCFullYear()}年${publicMonth.getUTCMonth() + 1}月`;
    const calendarMap = await calendarMapForMonth(facility.id, publicMonth);
    document.querySelector("#publicCalendar").innerHTML = renderPublicMonthCalendar(publicMonth, calendarMap, value("checkIn"), value("checkOut"));
  };
  document.querySelector("#publicPreviousMonth").onclick = async () => { publicMonth.setUTCMonth(publicMonth.getUTCMonth() - 1); await refreshPublicCalendar(); };
  document.querySelector("#publicNextMonth").onclick = async () => { publicMonth.setUTCMonth(publicMonth.getUTCMonth() + 1); await refreshPublicCalendar(); };
  document.querySelector("#publicCalendar").onclick = async event => {
    const dayCell = event.target.closest("[data-date]");
    if (!dayCell || dayCell.disabled) return;
    const selectedDate = dayCell.dataset.date;
    const checkInInput = document.querySelector("#checkIn");
    const checkOutInput = document.querySelector("#checkOut");
    const errorBox = document.querySelector("#publicError");
    errorBox.textContent = "";
    try {
      if (!checkInInput.value || checkOutInput.value) {
        const selectedDay = await getDoc(doc(db, "facilities", facility.id, "calendar", selectedDate));
        if (selectedDay.exists()) throw new Error("チェックイン日は空室の日を選んでください。");
        checkInInput.value = selectedDate;
        checkOutInput.value = "";
        checkOutInput.min = addDays(selectedDate, 1);
        calculated = null;
        document.querySelector("#priceResult").classList.add("hidden");
        document.querySelector("#requestForm").classList.add("hidden");
        showToast("次にチェックアウト日を選んでください。");
      } else if (selectedDate <= checkInInput.value) {
        const selectedDay = await getDoc(doc(db, "facilities", facility.id, "calendar", selectedDate));
        if (selectedDay.exists()) throw new Error("チェックイン日は空室の日を選んでください。");
        checkInInput.value = selectedDate;
        checkOutInput.value = "";
        checkOutInput.min = addDays(selectedDate, 1);
        showToast("チェックイン日を選び直しました。");
      } else {
        const dates = stayDates(checkInInput.value, selectedDate);
        if (!dates.length || dates.length > 30) throw new Error("宿泊期間は最大30泊です。");
        const dateSnaps = await Promise.all(dates.map(day => getDoc(doc(db, "facilities", facility.id, "calendar", day))));
        const unavailable = dateSnaps.find(item => item.exists());
        if (unavailable) throw new Error(`${unavailable.id}は予約できません。別の日程を選んでください。`);
        checkOutInput.value = selectedDate;
        showToast("チェックイン日とチェックアウト日を選択しました。");
      }
      await refreshPublicCalendar();
    } catch (error) {
      errorBox.textContent = readableError(error);
    }
  };
  document.querySelector("#checkIn").onchange = async () => {
    const checkIn = value("checkIn");
    document.querySelector("#checkOut").min = checkIn ? addDays(checkIn, 1) : addDays(todayString(), 1);
    if (value("checkOut") && value("checkOut") <= checkIn) document.querySelector("#checkOut").value = "";
    await refreshPublicCalendar();
  };
  document.querySelector("#checkOut").onchange = refreshPublicCalendar;
  document.querySelector("#calculatePrice").onclick = async () => {
    const errorBox = document.querySelector("#publicError");
    errorBox.textContent = "";
    try {
      const checkIn = value("checkIn");
      const checkOut = value("checkOut");
      const guests = numberValue("guestCount");
      const dates = stayDates(checkIn, checkOut);
      if (checkIn < todayString() || !dates.length || dates.length > 30) throw new Error("宿泊日を確認してください（最大30泊）。");
      if (dates.length < Number(facility.minNights)) throw new Error(`最低宿泊日数は${facility.minNights}泊です。`);
      if (!Number.isInteger(guests) || guests < 1 || guests > Number(facility.maxGuests)) throw new Error(`宿泊人数は1〜${facility.maxGuests}名で入力してください。`);
      const dateSnaps = await Promise.all(dates.map(day => getDoc(doc(db, "facilities", facility.id, "calendar", day))));
      const unavailable = dateSnaps.find(item => item.exists());
      if (unavailable) throw new Error(`${unavailable.id}は予約できません。日程を変更してください。`);
      const price = calculatePrice(facility, guests, dates);
      calculated = { checkIn, checkOut, guests, dates, ...price };
      const priceNotes = [`基本料金 ${yen(price.nightly)}×${dates.length}泊`];
      if (price.surchargeTotal) priceNotes.push(`割増料金 ＋${yen(price.surchargeTotal)}`);
      if (price.discount) priceNotes.push(`連泊割引 −${yen(price.discount)}`);
      document.querySelector("#priceResult").innerHTML = `<span class="price-total">${yen(price.total)}</span><span>${dates.length}泊・${guests}名（${priceNotes.join("、")}）</span>`;
      document.querySelector("#priceResult").classList.remove("hidden");
      document.querySelector("#requestForm").classList.remove("hidden");
    } catch (error) {
      calculated = null;
      document.querySelector("#priceResult").classList.add("hidden");
      document.querySelector("#requestForm").classList.add("hidden");
      errorBox.textContent = readableError(error);
    }
  };
  document.querySelector("#submitRequest").onclick = async () => {
    const errorBox = document.querySelector("#publicError");
    errorBox.textContent = "";
    try {
      if (!calculated) throw new Error("先に料金を計算してください。");
      const name = value("guestName");
      const email = value("guestEmail");
      const phone = value("guestPhone");
      if (!name || !email) throw new Error("代表者名とメールアドレスを入力してください。");
      if (!document.querySelector("#guestEmail").checkValidity()) throw new Error("メールアドレスを正しく入力してください。");
      if (!auth.currentUser) await signInAnonymously(auth);
      const bookingRef = doc(collection(db, "facilities", facility.id, "bookings"));
      await runTransaction(db, async transaction => {
        const freshFacilitySnap = await transaction.get(facilityRef);
        if (!freshFacilitySnap.exists() || freshFacilitySnap.data().published !== true) throw new Error("現在、予約を受け付けていません。");
        const calendarRefs = calculated.dates.map(day => doc(db, "facilities", facility.id, "calendar", day));
        const calendarSnaps = [];
        for (const ref of calendarRefs) calendarSnaps.push(await transaction.get(ref));
        if (calendarSnaps.some(item => item.exists())) throw new Error("ほかの予約が入りました。日程を選び直してください。");
        const freshPrice = calculatePrice(freshFacilitySnap.data(), calculated.guests, calculated.dates);
        transaction.set(bookingRef, {
          requesterUid: auth.currentUser.uid,
          name,
          email,
          phone,
          checkIn: calculated.checkIn,
          checkOut: calculated.checkOut,
          dates: calculated.dates,
          guests: calculated.guests,
          total: freshPrice.total,
          status: "pending",
          createdAt: serverTimestamp()
        });
        calendarRefs.forEach(ref => transaction.set(ref, { status: "pending", bookingId: bookingRef.id }));
      });
      app.innerHTML = `<section class="panel narrow"><p class="eyebrow">Request received</p><h1>予約リクエストを受け付けました</h1><p>施設管理者が外部予約サイトを確認してから連絡します。現在はまだ予約確定ではありません。</p><div class="price-box"><strong>受付番号</strong><br>${escapeHtml(bookingRef.id)}</div><p class="muted small">この番号を控えておいてください。</p></section>`;
    } catch (error) {
      errorBox.textContent = readableError(error);
    }
  };
  await refreshPublicCalendar();
}

async function start() {
  const user = await authReady();
  if (publicFacilityId) {
    await renderPublicFacility(publicFacilityId);
    return;
  }
  if (!user || user.isAnonymous) {
    if (user?.isAnonymous) await signOut(auth);
    renderLogin();
    return;
  }
  currentUser = user;
  currentIsPlatformAdmin = user.email === "miki@reservation.invalid";
  if (manageFacilityId) await renderFacilityManager(manageFacilityId);
  else await renderDashboard();
}

start().catch(error => {
  console.error(error);
  app.innerHTML = `<section class="panel narrow"><h1>読み込めませんでした</h1><p class="error">${escapeHtml(readableError(error))}</p><button class="btn" onclick="location.reload()">再読み込み</button></section>`;
});
