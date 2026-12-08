import {
  applyAnnualBalancePolicy,
  clampManagedLeaveToPolicy,
  getCountryOptions,
  employeeCountriesMissingHolidayYear,
  getEmployeePublicHolidays,
  getPublicHolidaysForCountry,
  getMaxAccumulationDays,
  leaveDaySpan,
  getPolicyDocumentLinks,
  getPolicyForEmployee,
  getSickBalance,
  getSickOpeningDays,
  getStatutoryAccrualPerMonth,
  inferCountryFromName,
  initLeavePolicies,
  migrateEmployeesToPolicies,
  resolveAnnualAccrualPerMonth,
  round2,
  round4,
} from "./leave-policies.js";

let currentUser = null;

async function fetchCurrentUser() {
  const res = await fetch("/api/auth/me", { cache: "no-store" });
  if (!res.ok) {
    window.location.href = "/login.html";
    return null;
  }
  const data = await res.json();
  currentUser = data.user || null;
  return currentUser;
}

function applyRoleVisibility(user) {
  const role = user?.role || "";
  const isAdmin = role === "admin";
  const isExco = role === "exco";
  const isEmployee = role === "employee";
  const canManageEmployees = isAdmin || isExco;

  const setRoleShown = (id, shown) => {
    document.getElementById(id)?.classList.toggle("role-hidden", !shown);
    document.querySelector(`.nav-item[data-nav="${id}"]`)?.classList.toggle("role-hidden", !shown);
  };

  setRoleShown("admin-employee-create-panel", isAdmin);
  setRoleShown("users-panel", isAdmin);
  setRoleShown("manage-employees-panel", canManageEmployees);
  const manageForm = document.getElementById("manage-employee-form");
  if (manageForm && !canManageEmployees) manageForm.style.display = "none";

  const deleteBtn = document.getElementById("manage-delete-btn");
  if (deleteBtn) deleteBtn.style.display = isAdmin ? "" : "none";

  setRoleShown("leave-request-panel", isAdmin || isEmployee || isExco);
  setRoleShown("leave-approvals-panel", isExco || isAdmin || isEmployee);
  setRoleShown("reporting-panel", isAdmin || isExco);

  const exportBtn = document.getElementById("export-data-btn");
  const importBtn = document.getElementById("import-data-btn");
  if (exportBtn) exportBtn.style.display = isAdmin ? "" : "none";
  if (importBtn) importBtn.style.display = isAdmin ? "" : "none";

  const label = document.getElementById("session-user-label");
  if (label && user) {
    label.textContent = `${user.name || user.email} (${user.role})`;
  }
}

function refreshPanelSelects(panelId) {
  if (panelId === "leave-request-panel") {
    renderEmployeeSelect(lastEmployees);
  } else if (panelId === "manage-employees-panel") {
    renderManageEmployeeSelect(lastEmployees);
  } else if (panelId === "reporting-panel") {
    renderReportEmployeeSelect(lastEmployees);
  } else if (panelId === "users-panel") {
    renderUserEmployeeLink(lastEmployees);
  }
}

function showAppSection(panelId) {
  const target = panelId || "dashboard-panel";
  document.querySelectorAll(".app-panel").forEach((panel) => {
    panel.classList.toggle("is-active", panel.id === target);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("is-active", btn.getAttribute("data-nav") === target);
  });
  refreshPanelSelects(target);
}

function setupAppNav() {
  const nav = document.getElementById("app-nav");
  if (!nav) return;
  nav.addEventListener("click", (e) => {
    const btn = e.target.closest(".nav-item");
    if (!btn || btn.classList.contains("role-hidden")) return;
    const target = btn.getAttribute("data-nav");
    if (target) showAppSection(target);
  });
  showAppSection("dashboard-panel");
}

function updateApprovalsNavBadge(requests = lastRequests) {
  const pending = (requests || []).filter((r) => r.status === "pending").length;
  const btn = document.getElementById("nav-leave-approvals");
  const badge = document.getElementById("nav-approvals-badge");
  if (btn) btn.classList.toggle("has-alert", pending > 0);
  if (badge) {
    badge.hidden = pending === 0;
    badge.textContent = String(pending);
  }
}

async function loadLeaveRequests() {
  const res = await fetch("/api/leave-requests", { cache: "no-store" });
  if (!res.ok) return [];
  return res.json();
}

async function loadTeamCalendar() {
  const res = await fetch("/api/dashboard-overview", { cache: "no-store" });
  if (!res.ok) return teamCalendar;
  teamCalendar = await res.json();
  return teamCalendar;
}

function refreshTeamCalendarThenRender() {
  if (teamCalendarRefresh) return teamCalendarRefresh;
  teamCalendarRefresh = loadTeamCalendar()
    .then(() => {
      teamCalendarRefresh = null;
      renderDashboard(lastEmployees, lastRequests);
    })
    .catch(() => {
      teamCalendarRefresh = null;
    });
  return teamCalendarRefresh;
}

function renderLeaveRequests(requests) {
  lastRequests = Array.isArray(requests) ? requests : [];
  const tbody = document.getElementById("leave-requests-tbody");
  if (!tbody) {
    renderDashboard(lastEmployees, lastRequests);
    return;
  }
  tbody.innerHTML = "";
  if (!requests.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="7" class="muted">No leave requests yet.</td>`;
    tbody.appendChild(tr);
    renderDashboard(lastEmployees, lastRequests);
    return;
  }

  const canDecide = currentUser?.role === "exco" || currentUser?.role === "admin";
  for (const req of requests) {
    const tr = document.createElement("tr");
    const dateStr = req.dateISO ? String(req.dateISO).slice(0, 10) : "";
    let actions = "—";
    if (canDecide && req.status === "pending") {
      actions = `<button type="button" class="btn btn-primary btn-approve" data-id="${req.id}">Approve</button>
        <button type="button" class="btn btn-ghost btn-reject" data-id="${req.id}">Reject</button>`;
    }
    tr.innerHTML = `
      <td>${escapeHtml(req.employeeName || "")}</td>
      <td>${escapeHtml(leaveTypeLabel(req.type))}</td>
      <td>${escapeHtml(String(req.days))}</td>
      <td>${escapeHtml(formatDisplayDate(dateStr) || dateStr)}</td>
      <td>${escapeHtml(req.status)}</td>
      <td>${escapeHtml(req.requestedByEmail || "")}</td>
      <td>${actions}</td>
    `;
    tbody.appendChild(tr);
  }
  renderDashboard(lastEmployees, lastRequests);
}

async function loadUsers() {
  if (currentUser?.role !== "admin") return [];
  const res = await fetch("/api/users", { cache: "no-store" });
  if (!res.ok) return [];
  return res.json();
}

function renderUsers(userList, employees) {
  const tbody = document.getElementById("users-tbody");
  if (!tbody) return;
  tbody.innerHTML = "";
  if (!userList.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="6" class="muted">No users yet.</td>`;
    tbody.appendChild(tr);
    return;
  }
  const empMap = new Map((employees || []).map((e) => [e.id, e.name]));
  for (const u of userList) {
    const tr = document.createElement("tr");
    const selfLabel = currentUser?.id === u.id ? " (you)" : "";
    tr.innerHTML = `
      <td>${escapeHtml(u.name || "")}${escapeHtml(selfLabel)}</td>
      <td>${escapeHtml(u.email || "")}</td>
      <td>${escapeHtml(u.role || "")}</td>
      <td>${escapeHtml(u.employeeId ? empMap.get(u.employeeId) || u.employeeId : "—")}</td>
      <td>${u.active === false ? "No" : "Yes"}</td>
      <td>
        <button type="button" class="btn btn-ghost btn-reset-password" data-id="${escapeHtml(u.id)}" data-email="${escapeHtml(u.email || "")}">
          Reset password
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

function renderUserEmployeeLink(employees) {
  const sel = document.getElementById("user-employee-link");
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = `<option value="">None</option>`;
  for (const emp of sortEmployeesByFirstName(employees)) {
    const opt = document.createElement("option");
    opt.value = emp.id;
    opt.textContent = emp.name;
    sel.appendChild(opt);
  }
  if (current) sel.value = current;
}

// Leave management.
// If the server is running with Postgres configured, data is stored in Postgres.
// Otherwise it falls back to localStorage in the browser.
// Baseline: all starting balances are effective from 1 Jan 2026.
// Branding is loaded from config/brand.json for white-label customization.

let lastEmployees = [];
let lastRequests = [];
let teamCalendar = null;
let teamCalendarRefresh = null;

const STORAGE_KEY = "leave-manager-employees-v1";
const BASELINE_YEAR = 2026;
const BRAND_CONFIG_PATH = "/config/brand.json";

const DEFAULT_BRAND = {
  productName: "Leave Manager",
  companyName: "Your Company",
  pageTitle: "Leave Manager",
  logoPath: "",
  websiteUrl: "",
  accentColor: "#ED1E24",
  accentHover: "#C4191E",
};

async function loadBrandConfig() {
  try {
    const res = await fetch(BRAND_CONFIG_PATH, { cache: "no-store" });
    if (!res.ok) return { ...DEFAULT_BRAND };
    const data = await res.json();
    return { ...DEFAULT_BRAND, ...(data || {}) };
  } catch {
    return { ...DEFAULT_BRAND };
  }
}

function applyBrand(brand) {
  const title = brand.pageTitle || brand.productName || DEFAULT_BRAND.pageTitle;
  document.title = title;

  if (brand.accentColor) {
    document.documentElement.style.setProperty("--accent", brand.accentColor);
  }
  if (brand.accentHover) {
    document.documentElement.style.setProperty("--accent-hover", brand.accentHover);
  }
  if (brand.accentColor) {
    document.documentElement.style.setProperty(
      "--accent-soft",
      `${brand.accentColor}1a`,
    );
  }

  const brandText = document.getElementById("brand-text");
  const brandLink = document.getElementById("brand-link");
  const brandLogo = document.getElementById("brand-logo");

  const logoPath = (brand.logoPath || "").trim();
  const websiteUrl = (brand.websiteUrl || "").trim();
  const label = brand.productName || DEFAULT_BRAND.productName;

  const versionEl = document.getElementById("app-version");
  if (versionEl) {
    const version = String(brand.appVersion || "").trim();
    if (version) {
      versionEl.textContent = version.startsWith("v") ? version : `v${version}`;
      versionEl.hidden = false;
    } else {
      versionEl.hidden = true;
    }
  }

  if (logoPath && brandLink && brandLogo) {
    brandLogo.src = logoPath;
    brandLogo.alt = brand.companyName || label;
    if (websiteUrl) {
      brandLink.href = websiteUrl;
    } else {
      brandLink.removeAttribute("href");
      brandLink.removeAttribute("target");
      brandLink.style.cursor = "default";
    }
    brandLink.style.display = "flex";
    if (brandText) brandText.style.display = "none";
  } else if (brandText) {
    brandText.textContent = label;
    brandText.style.display = "block";
    if (brandLink) brandLink.style.display = "none";
  }
}

async function logToServer(data) {
  try {
    await fetch("/api/log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  } catch {
    // Server may not be running
  }
}
const BASELINE_MONTH_INDEX = 0; // January (0-based)

async function loadEmployees() {
  // Preferred: server API (Postgres or file store).
  try {
    const res = await fetch("/api/employees", { cache: "no-store" });
    if (res.status === 401) {
      window.location.href = "/login.html";
      return [];
    }
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) return data;
      if (data && Array.isArray(data.employees)) return data.employees;
    }
  } catch {
    // Fall back below.
  }

  // Fallback: localStorage (previous behavior).
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

async function saveEmployees(employees) {
  // Preferred: Postgres via server API.
  try {
    const res = await fetch("/api/employees/bulk-replace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employees }),
    });
    if (res.ok) return;
  } catch {
    // Fall back below.
  }

  // Fallback: localStorage.
  localStorage.setItem(STORAGE_KEY, JSON.stringify(employees));
}

async function exportEmployees() {
  const employees = await loadEmployees();
  const backup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    employees,
  };
  try {
    const res = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(backup),
    });
    const data = await res.json();
    if (data.ok) {
      alert("Backup saved to project folder: " + (data.filename || "leave-manager-backup.json"));
    } else {
      throw new Error(data.error || "Export failed");
    }
  } catch (err) {
    alert("Export failed. Make sure the server is running (node server.js). " + (err.message || ""));
  }
}

async function importEmployees(employees) {
  if (!Array.isArray(employees)) return false;
  for (const emp of employees) {
    if (!emp || typeof emp.name !== "string" || !emp.id) return false;
  }
  await saveEmployees(employees);
  return true;
}

function createEmployee(data) {
  const id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  const country = data.country || inferCountryFromName(data.name) || "";
  return {
    id,
    name: data.name,
    country,
    startDisplay: data.startDisplay, // MM/YY text
    annualStart: data.annualStart,
    sickStart: data.sickStart,
    familyStart: data.familyStart,
    studyStart: data.studyStart,
    religiousStart: data.religiousStart,
    annualAccrualPerMonth: data.annualAccrualPerMonth,
    annualMaxCarryOver: data.annualMaxCarryOver,
    // Each transaction: { type, days, dateISO }
    transactions: [],
  };
}

function updateEmployee(employees, employeeId, data) {
  const idx = employees.findIndex((e) => e.id === employeeId);
  if (idx === -1) return employees;
  const emp = employees[idx];
  const updated = {
    ...emp,
    id: emp.id,
    transactions: emp.transactions,
    name: data.name,
    country: data.country || inferCountryFromName(data.name) || emp.country || "",
    startDisplay: data.startDisplay,
    annualStart: data.annualStart,
    sickStart: data.sickStart,
    familyStart: data.familyStart,
    studyStart: data.studyStart,
    religiousStart: data.religiousStart,
    annualAccrualPerMonth: data.annualAccrualPerMonth,
    annualMaxCarryOver: data.annualMaxCarryOver,
  };
  const next = [...employees];
  next[idx] = updated;
  return next;
}

/** Year-end carry cap: policy hard cap takes precedence, else configured max carry-over. */
function resolveYearEndCarryCap(emp, asOfDate = new Date()) {
  const policy = getPolicyForEmployee(emp);
  const policyMax = getMaxAccumulationDays(emp, asOfDate);
  if (policy?.capType === "hard" && policyMax != null) {
    return policyMax;
  }
  return parseCarryCap(emp.annualMaxCarryOver);
}

function deleteEmployee(employees, employeeId) {
  return employees.filter((e) => e.id !== employeeId);
}

function addTransaction(employees, employeeId, tx) {
  const idx = employees.findIndex((e) => e.id === employeeId);
  if (idx === -1) return employees;
  const emp = employees[idx];
  const updated = {
    ...emp,
    transactions: [
      ...emp.transactions,
      {
        type: tx.type,
        days: tx.days,
        dateISO: tx.dateISO,
      },
    ],
  };
  const next = [...employees];
  next[idx] = updated;
  return next;
}

// --- Balance calculation helpers ---

function monthsSinceBaseline(date) {
  const year = date.getFullYear();
  const month = date.getMonth(); // 0-based
  return (year - BASELINE_YEAR) * 12 + (month - BASELINE_MONTH_INDEX);
}

/** YYYYMMDD integer for timezone-safe day comparisons. */
function dateKey(date) {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * Accrual is credited on the last day of each month.
 * Returns how many months in `year` have completed (ended) on/before asOfDate,
 * counting only from the baseline month onward.
 */
function completedAccrualMonthsInYear(year, asOfDate) {
  let count = 0;
  const asOfKey = dateKey(asOfDate);
  for (let month = 0; month < 12; month++) {
    if (year < BASELINE_YEAR) return 0;
    if (year === BASELINE_YEAR && month < BASELINE_MONTH_INDEX) continue;
    if (
      year > asOfDate.getFullYear() ||
      (year === asOfDate.getFullYear() && month > asOfDate.getMonth())
    ) {
      break;
    }
    const lastDay = new Date(year, month + 1, 0).getDate();
    const monthEndKey = year * 10000 + (month + 1) * 100 + lastDay;
    if (asOfKey >= monthEndKey) count += 1;
  }
  return count;
}

function parseCarryCap(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (Number.isNaN(n)) return null;
  return Math.max(0, n);
}

function annualTakenInYear(txs, year, asOfDate) {
  let total = 0;
  const asOfKey = dateKey(asOfDate);
  for (const tx of txs) {
    if (tx.type !== "annual") continue;
    const days = Number(tx.days) || 0;
    if (!days) continue;
    const d = tx.dateISO ? new Date(tx.dateISO) : asOfDate;
    if (d.getFullYear() !== year) continue;
    if (dateKey(d) > asOfKey) continue;
    total += days;
  }
  return total;
}

/**
 * Annual balance with end-of-month accrual and year-end carry-over cap.
 * Hard accumulation caps (e.g. ZA 25 days) apply as a ceiling on the final
 * balance so Manage Employees can set any value up to the cap.
 * Carry-over is applied when entering the next calendar year.
 */
function getAnnualBalanceForEmployee(emp, asOfDate = new Date()) {
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  const rate = resolveAnnualAccrualPerMonth(emp, asOfDate);
  const carryCap = resolveYearEndCarryCap(emp, asOfDate);
  const policy = getPolicyForEmployee(emp);
  const hardCap =
    policy?.capType === "hard" ? getMaxAccumulationDays(emp, asOfDate) : null;

  let balance = Number(emp.annualStart) || 0;
  const endYear = asOfDate.getFullYear();

  for (let year = BASELINE_YEAR; year <= endYear; year++) {
    balance += rate * completedAccrualMonthsInYear(year, asOfDate);
    balance -= annualTakenInYear(txs, year, asOfDate);

    // Apply max carry-over when rolling into the next year.
    if (year < endYear && carryCap != null) {
      balance = Math.min(balance, carryCap);
    }
  }

  // Policy hard cap is a ceiling only (e.g. SA max 25 days).
  if (hardCap != null) {
    balance = Math.min(balance, hardCap);
  }

  return balance;
}

function getBalancesForEmployee(emp, asOfDate = new Date()) {
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  const sickResult = getSickBalance(emp, asOfDate);

  let sickTaken = 0;
  let familyTaken = 0;
  let studyTaken = 0;
  let religiousTaken = 0;

  const currentYear = asOfDate.getFullYear();

  for (const tx of txs) {
    const days = Number(tx.days) || 0;
    if (!days) continue;
    const d = tx.dateISO ? new Date(tx.dateISO) : asOfDate;
    const year = d.getFullYear();

    // Family/Study/Religious reset on 1 January (current-year deductions only).
    // Sick leave follows the employee's country cycle from 1 January 2026.
    switch (tx.type) {
      case "sick":
        if (!sickResult && year === currentYear) sickTaken += days;
        break;
      case "family":
        if (year === currentYear) familyTaken += days;
        break;
      case "study":
        if (year === currentYear) studyTaken += days;
        break;
      case "religious":
        if (year === currentYear) religiousTaken += days;
        break;
      default:
        break;
    }
  }

  const annualRaw = getAnnualBalanceForEmployee(emp, asOfDate);
  const policyResult = applyAnnualBalancePolicy(emp, annualRaw, asOfDate);
  const accrualRate = resolveAnnualAccrualPerMonth(emp, asOfDate);

  const clamp = (v) => round2(Math.max(0, v));

  return {
    annual: clamp(policyResult.balance),
    annualRaw: clamp(annualRaw),
    sick: clamp(sickResult ? sickResult.balance : emp.sickStart - sickTaken),
    sickNote: sickResult?.note || "",
    family: clamp(emp.familyStart - familyTaken),
    study: clamp(emp.studyStart - studyTaken),
    religious: clamp(emp.religiousStart - religiousTaken),
    accrualRate,
    policyWarnings: [...policyResult.warnings, ...(sickResult?.warnings || [])],
    policyCapped: policyResult.capped,
  };
}

/** Solve for annualStart so displayed annual balance matches a target value. */
function resolveAnnualStartForTargetBalance(emp, targetAnnual, asOfDate = new Date()) {
  let target = round2(Math.max(0, Number(targetAnnual) || 0));
  const policy = getPolicyForEmployee(emp);
  const hardCap =
    policy?.capType === "hard" ? getMaxAccumulationDays(emp, asOfDate) : null;
  // South Africa (and other hard-cap countries): any value up to the cap is allowed.
  if (hardCap != null) target = Math.min(target, hardCap);

  const rate = resolveAnnualAccrualPerMonth(emp, asOfDate);
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  const year = asOfDate.getFullYear();
  const leave = annualTakenInYear(txs, year, asOfDate);
  const accrued = rate * completedAccrualMonthsInYear(year, asOfDate);

  return round2(target + leave - accrued);
}

/**
 * Apply manage-form values to an employee, respecting leave policy limits.
 * Returns { employees, updatedEmp, afterBalances, adjustments, appliedAnnual }.
 */
async function saveManagedEmployeeUpdate(employeeId, fields) {
  let {
    name,
    country,
    startDisplay,
    userAnnual,
    userSick,
    userFamily,
    userStudy,
    userReligious,
    accrualInput,
    annualMaxCarryOver,
  } = fields;

  const policyEmp = { country, name, startDisplay };
  const clampValues = { annual: userAnnual, accrual: accrualInput };
  if (annualMaxCarryOver != null) clampValues.maxCarry = annualMaxCarryOver;
  const clamped = clampManagedLeaveToPolicy(policyEmp, clampValues);
  const adjustments = clamped.adjustments.slice();
  userAnnual = clamped.annual;
  const accrual = clamped.accrual;
  if (annualMaxCarryOver != null) annualMaxCarryOver = clamped.maxCarry;

  let employees = await loadEmployees();
  const currentEmp = employees.find((e) => e.id === employeeId);
  if (!currentEmp) throw new Error("Employee not found.");

  const taken = getLeaveTakenForEmployee(currentEmp);
  const sickPolicy = getSickBalance({ ...currentEmp, country, name });
  if (sickPolicy && Math.abs(userSick - sickPolicy.balance) > 0.001) {
    adjustments.push({
      field: "sick",
      requested: userSick,
      applied: sickPolicy.balance,
      message: `Sick leave stays at ${sickPolicy.balance.toFixed(2)} days under ${sickPolicy.countryName} policy. ${sickPolicy.note}`,
    });
  }
  const empForSolve = {
    ...currentEmp,
    country,
    startDisplay,
    annualAccrualPerMonth: accrual,
    ...(annualMaxCarryOver != null ? { annualMaxCarryOver } : {}),
  };

  const appliedAnnual = userAnnual;
  const resolvedAnnualStart = resolveAnnualStartForTargetBalance(
    empForSolve,
    appliedAnnual,
  );

  const updatePayload = {
    name,
    country,
    startDisplay,
    annualStart: resolvedAnnualStart,
    sickStart:
      sickPolicy?.openingDays != null ? sickPolicy.openingDays : userSick + taken.sickTaken,
    familyStart: userFamily + taken.familyTaken,
    studyStart: userStudy + taken.studyTaken,
    religiousStart: userReligious + taken.religiousTaken,
    annualAccrualPerMonth: accrual,
  };
  if (annualMaxCarryOver != null) {
    updatePayload.annualMaxCarryOver = annualMaxCarryOver;
  }

  employees = updateEmployee(employees, employeeId, updatePayload);
  await saveEmployees(employees);

  // Reload so the balances table always reflects persisted values.
  employees = await loadEmployees();
  const updatedEmp = employees.find((e) => e.id === employeeId);
  const afterBalances = updatedEmp ? getBalancesForEmployee(updatedEmp) : null;

  return {
    employees,
    updatedEmp,
    afterBalances,
    adjustments,
    appliedAnnual,
    accrual,
    annualMaxCarryOver,
  };
}

function getLeaveTakenForEmployee(emp, asOfDate = new Date()) {
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  let annualTaken = 0, sickTaken = 0, familyTaken = 0, studyTaken = 0, religiousTaken = 0;
  const currentYear = asOfDate.getFullYear();
  for (const tx of txs) {
    const days = Number(tx.days) || 0;
    if (!days) continue;
    const d = tx.dateISO ? new Date(tx.dateISO) : asOfDate;
    const year = d.getFullYear();
    if (tx.type === "annual") annualTaken += days;
    else if (tx.type === "sick" && year === currentYear) sickTaken += days;
    else if (tx.type === "family" && year === currentYear) familyTaken += days;
    else if (tx.type === "study" && year === currentYear) studyTaken += days;
    else if (tx.type === "religious" && year === currentYear) religiousTaken += days;
  }
  return { annualTaken, sickTaken, familyTaken, studyTaken, religiousTaken };
}

// --- Rendering ---

function sortEmployeesByFirstName(employees) {
  return [...employees].sort((a, b) => {
    const firstA = (a.name || "").trim().split(/\s+/)[0] || "";
    const firstB = (b.name || "").trim().split(/\s+/)[0] || "";
    return firstA.localeCompare(firstB, undefined, { sensitivity: "base" });
  });
}

function renderCurrentDate() {
  const el = document.getElementById("current-date-label");
  if (!el) return;
  const now = new Date();
  const fmt = now.toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  el.textContent = fmt;
}

function countryLabel(code) {
  const policy = getPolicyForEmployee({ country: code, name: "" });
  return policy ? policy.name : code || "—";
}

function toIsoDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseIsoDateLocal(iso) {
  if (!iso) return null;
  const s = String(iso).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function yearLeaveTaken(emp, year) {
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  const taken = { annual: 0, sick: 0, family: 0, study: 0, religious: 0, total: 0 };
  for (const tx of txs) {
    const type = tx.type;
    if (!Object.prototype.hasOwnProperty.call(taken, type) || type === "total") continue;
    const days = Number(tx.days) || 0;
    if (!days) continue;
    const d = parseIsoDateLocal(tx.dateISO);
    if (!d || d.getFullYear() !== year) continue;
    taken[type] += days;
    taken.total += days;
  }
  return taken;
}

function monthLeaveTaken(emp, asOfDate) {
  const txs = Array.isArray(emp.transactions) ? emp.transactions : [];
  const year = asOfDate.getFullYear();
  const month = asOfDate.getMonth();
  let total = 0;
  for (const tx of txs) {
    const days = Number(tx.days) || 0;
    if (!days || !tx.dateISO) continue;
    const d = parseIsoDateLocal(tx.dateISO);
    if (!d) continue;
    if (d.getFullYear() === year && d.getMonth() === month) total += days;
  }
  return total;
}

function countryForEmployee(emp) {
  return emp?.country || inferCountryFromName(emp?.name) || null;
}

function collectLeaveSpans(employees, requests) {
  const items = [];
  const people = employees || [];
  for (const emp of people) {
    const country = countryForEmployee(emp);
    for (const tx of emp.transactions || []) {
      const span = workingDaySpanLocal(tx.dateISO, tx.days, country);
      if (!span) continue;
      items.push({
        name: emp.name || "",
        type: tx.type,
        days: Number(tx.days) || 0,
        start: span.start,
        end: span.end,
        returnDate: span.returnDate,
        leaveDates: span.leaveDates || [],
        status: "approved",
      });
    }
  }
  for (const req of requests || []) {
    if (!req || req.status !== "pending") continue;
    const emp =
      people.find((person) => person.id === req.employeeId) ||
      people.find((person) => person.name === req.employeeName);
    const country = countryForEmployee(emp) || inferCountryFromName(req.employeeName);
    const span = workingDaySpanLocal(req.dateISO, req.days, country);
    if (!span) continue;
    items.push({
      name: req.employeeName || emp?.name || "",
      type: req.type,
      days: Number(req.days) || 0,
      start: span.start,
      end: span.end,
      returnDate: span.returnDate,
      leaveDates: span.leaveDates || [],
      status: "pending",
    });
  }
  return items;
}

function spanContainsDay(span, day) {
  if (!span) return false;
  const k = dateKey(day);
  return dateKey(span.start) <= k && k <= dateKey(span.end);
}

function formatSpanLabel(item) {
  const start = formatDisplayDate(toIsoDateLocal(item.start));
  const end = formatDisplayDate(toIsoDateLocal(item.end));
  const back = item.returnDate ? formatDisplayDate(toIsoDateLocal(item.returnDate)) : "";
  const range = start === end ? start : `${start} – ${end}`;
  const backText = back ? `, back ${back}` : "";
  const pending = item.status === "pending" ? " (pending)" : "";
  return `${item.name} — ${leaveTypeLabel(item.type)} ${Number(item.days).toFixed(2)}d (${range}${backText})${pending}`;
}

function setListContent(el, items, emptyText) {
  if (!el) return;
  el.innerHTML = "";
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = emptyText;
    el.appendChild(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    if (item.className) li.className = item.className;
    li.textContent = item.text;
    el.appendChild(li);
  }
}

function renderDashboard(employees = lastEmployees, requests = lastRequests) {
  lastEmployees = Array.isArray(employees) ? employees : [];
  lastRequests = Array.isArray(requests) ? requests : [];
  updateApprovalsNavBadge(lastRequests);

  const statsEl = document.getElementById("dashboard-stats");
  if (!statsEl) return;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const year = today.getFullYear();
  const horizon = new Date(today);
  horizon.setDate(horizon.getDate() + 14);

  const pending = lastRequests.filter((r) => r.status === "pending");
  const calendarEmployees = Array.isArray(teamCalendar?.employees)
    ? teamCalendar.employees
    : lastEmployees;
  const calendarRequests = Array.isArray(teamCalendar?.leaveRequests)
    ? teamCalendar.leaveRequests
    : lastRequests;
  const spans = collectLeaveSpans(calendarEmployees, calendarRequests);
  const todayIso = toIsoDateLocal(today);
  const onLeave = spans.filter(
    (s) => s.status === "approved" && (s.leaveDates || []).includes(todayIso),
  );
  const upcoming = spans
    .filter((s) => dateKey(s.start) > dateKey(today) && dateKey(s.start) <= dateKey(horizon))
    .sort((a, b) => dateKey(a.start) - dateKey(b.start));

  let ytdTotal = 0;
  let monthTotal = 0;
  const mix = { annual: 0, sick: 0, family: 0, study: 0, religious: 0 };
  const rankings = [];

  for (const emp of lastEmployees) {
    const taken = yearLeaveTaken(emp, year);
    ytdTotal += taken.total;
    monthTotal += monthLeaveTaken(emp, today);
    mix.annual += taken.annual;
    mix.sick += taken.sick;
    mix.family += taken.family;
    mix.study += taken.study;
    mix.religious += taken.religious;
    rankings.push({ emp, taken });
  }
  rankings.sort((a, b) => b.taken.total - a.taken.total);

  const statTiles = [
    { label: "Employees", value: String(lastEmployees.length) },
    { label: "Pending approvals", value: String(pending.length), alert: pending.length > 0 },
    { label: "On leave today", value: String(onLeave.length) },
    { label: "Upcoming (14d)", value: String(upcoming.length) },
    { label: "Days taken YTD", value: ytdTotal.toFixed(1) },
    { label: "Days taken this month", value: monthTotal.toFixed(1) },
  ];
  statsEl.innerHTML = "";
  for (const tile of statTiles) {
    const div = document.createElement("div");
    div.className = "dashboard-stat";
    const label = document.createElement("div");
    label.className = "dashboard-stat-label";
    label.textContent = tile.label;
    const value = document.createElement("div");
    value.className = "dashboard-stat-value" + (tile.alert ? " alert" : "");
    value.textContent = tile.value;
    div.appendChild(label);
    div.appendChild(value);
    statsEl.appendChild(div);
  }

  const topBody = document.getElementById("dashboard-top-tbody");
  if (topBody) {
    topBody.innerHTML = "";
    const top = rankings.filter((r) => r.taken.total > 0).slice(0, 8);
    if (!top.length) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td colspan="5" class="muted">No leave recorded this year.</td>`;
      topBody.appendChild(tr);
    } else {
      for (const row of top) {
        const tr = document.createElement("tr");
        const other = row.taken.family + row.taken.study + row.taken.religious;
        tr.innerHTML = `
          <td>${escapeHtml(row.emp.name || "")}</td>
          <td class="cell-small">${row.taken.annual.toFixed(2)}</td>
          <td class="cell-small">${row.taken.sick.toFixed(2)}</td>
          <td class="cell-small">${other.toFixed(2)}</td>
          <td class="cell-small"><strong>${row.taken.total.toFixed(2)}</strong></td>
        `;
        topBody.appendChild(tr);
      }
    }
  }

  const mixEl = document.getElementById("dashboard-type-mix");
  if (mixEl) {
    mixEl.textContent = ytdTotal
      ? `YTD mix: Annual ${mix.annual.toFixed(1)} · Sick ${mix.sick.toFixed(1)} · Family ${mix.family.toFixed(1)} · Study ${mix.study.toFixed(1)} · Religious ${mix.religious.toFixed(1)}`
      : "";
  }

  const alerts = [];
  if (pending.length) {
    const names = [...new Set(pending.map((r) => r.employeeName || "Employee"))].slice(0, 4);
    const extra = pending.length > names.length ? ` +${pending.length - names.length} more` : "";
    alerts.push({
      className: "alert-warning",
      text: `${pending.length} leave request${pending.length === 1 ? "" : "s"} awaiting approval (${names.join(", ")}${extra}).`,
    });
  }
  if (onLeave.length) {
    alerts.push({
      className: "alert-info",
      text: `${onLeave.length} employee${onLeave.length === 1 ? " is" : "s are"} on leave today.`,
    });
  }

  for (const emp of lastEmployees) {
    const balances = getBalancesForEmployee(emp, now);
    for (const warn of balances.policyWarnings || []) {
      alerts.push({
        className: warn.level === "critical" ? "alert-critical" : "alert-warning",
        text: `${emp.name}: ${warn.message}`,
      });
    }
    const cap = getMaxAccumulationDays(emp, now);
    const policy = getPolicyForEmployee(emp);
    if (policy?.capType === "hard" && cap != null && balances.annual >= cap - 2 && balances.annual < cap) {
      alerts.push({
        className: "alert-warning",
        text: `${emp.name}: annual balance ${balances.annual.toFixed(2)} is near the ${cap}-day cap.`,
      });
    }
    if (balances.annual < 2) {
      alerts.push({
        className: "alert-warning",
        text: `${emp.name}: annual leave is low (${balances.annual.toFixed(2)} days).`,
      });
    }
    if ((Number(emp.sickStart) || 0) > 0 && balances.sick <= 0) {
      alerts.push({
        className: "alert-warning",
        text: `${emp.name}: sick leave balance is 0.`,
      });
    }
  }

  const holidayGap = employeeCountriesMissingHolidayYear(calendarEmployees, today);
  if (holidayGap.missing.length) {
    const names = holidayGap.missing.map((code) => countryLabel(code));
    alerts.push({
      className: "alert-warning",
      text: `${names.join(", ")} ${names.length === 1 ? "is" : "are"} missing ${holidayGap.year} public holidays. From 1 December each year the next year’s dates must be added.`,
    });
  }

  const seen = new Set();
  const uniqueAlerts = [];
  for (const alert of alerts) {
    if (seen.has(alert.text)) continue;
    seen.add(alert.text);
    uniqueAlerts.push(alert);
  }
  setListContent(
    document.getElementById("dashboard-alerts"),
    uniqueAlerts.slice(0, 12),
    "No alerts.",
  );
  setListContent(
    document.getElementById("dashboard-on-leave"),
    onLeave.map((item) => ({ text: formatSpanLabel(item) })),
    "Nobody is on leave today.",
  );
  setListContent(
    document.getElementById("dashboard-upcoming"),
    upcoming.slice(0, 8).map((item) => ({ text: formatSpanLabel(item) })),
    "No upcoming leave in the next 14 days.",
  );

  const holidayRows = [];
  for (const emp of calendarEmployees) {
    holidayRows.push(...getEmployeePublicHolidays(emp));
  }
  const todayKey = dateKey(today);
  const holidayItems = holidayRows
    .map((holiday) => {
      const parts = String(holiday.date).split("-").map(Number);
      if (parts.length !== 3 || parts.some((part) => !part)) return null;
      const when = new Date(parts[0], parts[1] - 1, parts[2]);
      const key = dateKey(when);
      return { ...holiday, when, key };
    })
    .filter(Boolean)
    .sort((a, b) => a.key - b.key || a.employeeName.localeCompare(b.employeeName));
  const formatHoliday = (holiday) => {
    const when = holiday.when.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
    return `${holiday.employeeName} (${holiday.countryName}) — ${when} — ${holiday.name}`;
  };
  setListContent(
    document.getElementById("dashboard-holidays-today"),
    holidayItems
      .filter((holiday) => holiday.key === todayKey)
      .map((holiday) => ({ className: "holiday-today", text: formatHoliday(holiday) })),
    "No public holiday today.",
  );
  setListContent(
    document.getElementById("dashboard-holidays-upcoming"),
    holidayItems
      .filter((holiday) => holiday.key > todayKey)
      .map((holiday) => ({ text: formatHoliday(holiday) })),
    "No upcoming public holidays.",
  );

  const dashDate = document.getElementById("dashboard-date-label");
  if (dashDate) {
    dashDate.textContent = now.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  renderDashboardCalendar(calendarEmployees, spans, today);

  if (!teamCalendar && !teamCalendarRefresh) refreshTeamCalendarThenRender();
}

function renderEmployeesTable(employees) {
  lastEmployees = Array.isArray(employees) ? employees : [];
  const tbody = document.getElementById("employees-tbody");
  if (!tbody) {
    renderDashboard(lastEmployees, lastRequests);
    return;
  }
  tbody.innerHTML = "";

  if (!employees.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 10;
    td.className = "muted";
    td.textContent = "No employees yet. Create one in Create Employee.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    renderDashboard(lastEmployees, lastRequests);
    return;
  }

  const now = new Date();
  const sorted = sortEmployeesByFirstName(employees);

  for (const emp of sorted) {
    const balances = getBalancesForEmployee(emp, now);
    const tr = document.createElement("tr");

    const nameTd = document.createElement("td");
    nameTd.textContent = emp.name;
    if (balances.policyWarnings?.length) {
      const warn = document.createElement("span");
      warn.className = "policy-warning-icon";
      warn.title = balances.policyWarnings.map((w) => w.message).join("\n");
      warn.textContent = " ⚠";
      nameTd.appendChild(warn);
    }

    const countryTd = document.createElement("td");
    countryTd.textContent = countryLabel(emp.country || inferCountryFromName(emp.name));
    countryTd.className = "cell-small muted";

    const startTd = document.createElement("td");
    startTd.textContent = emp.startDisplay || "";
    startTd.className = "cell-small muted";

    const annualTd = document.createElement("td");
    annualTd.className = "cell-small";
    annualTd.textContent = balances.annual.toFixed(2);
    if (balances.policyCapped || (balances.annualRaw != null && balances.annualRaw > balances.annual + 0.001)) {
      annualTd.title = `Uncapped running total: ${balances.annualRaw.toFixed(2)} days`;
    }

    const sickTd = document.createElement("td");
    sickTd.className = "cell-small";
    sickTd.textContent = balances.sick.toFixed(2);
    if (balances.sickNote) sickTd.title = balances.sickNote;

    const familyTd = document.createElement("td");
    familyTd.className = "cell-small";
    familyTd.textContent = balances.family.toFixed(2);

    const studyTd = document.createElement("td");
    studyTd.className = "cell-small";
    studyTd.textContent = balances.study.toFixed(2);

    const relTd = document.createElement("td");
    relTd.className = "cell-small";
    relTd.textContent = balances.religious.toFixed(2);

    const accrualTd = document.createElement("td");
    accrualTd.className = "cell-small muted";
    accrualTd.textContent = Number(balances.accrualRate).toFixed(4);
    if (balances.policyCapped) {
      accrualTd.title = `Uncapped balance: ${balances.annualRaw.toFixed(2)} days`;
    }

    const carryTd = document.createElement("td");
    carryTd.className = "cell-small muted";
    const carry = resolveYearEndCarryCap(emp, now);
    carryTd.textContent = carry == null ? "—" : carry.toFixed(2);

    tr.appendChild(nameTd);
    tr.appendChild(countryTd);
    tr.appendChild(startTd);
    tr.appendChild(annualTd);
    tr.appendChild(sickTd);
    tr.appendChild(familyTd);
    tr.appendChild(studyTd);
    tr.appendChild(relTd);
    tr.appendChild(accrualTd);
    tr.appendChild(carryTd);

    tbody.appendChild(tr);
  }
  renderDashboard(lastEmployees, lastRequests);
}

function renderEmployeeSelect(employees) {
  const sel = document.getElementById("leave-employee");
  if (!sel) return;
  const currentValue = sel.value;
  sel.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select employee";
  sel.appendChild(placeholder);

  let list = employees;
  const role = currentUser?.role;
  if ((role === "employee" || role === "exco") && currentUser?.employeeId) {
    list = employees.filter((e) => e.id === currentUser.employeeId);
  }

  const sorted = sortEmployeesByFirstName(list);
  for (const emp of sorted) {
    const opt = document.createElement("option");
    opt.value = emp.id;
    opt.textContent = emp.name;
    sel.appendChild(opt);
  }

  if (list.some((e) => e.id === currentValue)) {
    sel.value = currentValue;
  } else if (list.length === 1) {
    sel.value = list[0].id;
  }
}

function renderManageEmployeeSelect(employees) {
  const sel = document.getElementById("manage-employee-select");
  const formEl = document.getElementById("manage-employee-form");
  if (!sel) return;
  const currentValue = sel.value;
  sel.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select employee to manage";
  sel.appendChild(placeholder);

  const sorted = sortEmployeesByFirstName(employees);
  for (const emp of sorted) {
    const opt = document.createElement("option");
    opt.value = emp.id;
    opt.textContent = emp.name;
    sel.appendChild(opt);
  }

  if (employees.some((e) => e.id === currentValue)) {
    sel.value = currentValue;
    const emp = employees.find((e) => e.id === currentValue);
    if (emp) populateManageForm(emp);
  } else {
    if (formEl) formEl.style.display = "none";
  }
}

function renderReportEmployeeSelect(employees) {
  const sel = document.getElementById("report-employee-select");
  if (!sel) return;
  const currentValue = sel.value;
  sel.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select employee";
  sel.appendChild(placeholder);
  const sorted = sortEmployeesByFirstName(employees);
  for (const emp of sorted) {
    const opt = document.createElement("option");
    opt.value = emp.id;
    opt.textContent = emp.name;
    sel.appendChild(opt);
  }
  if (employees.some((e) => e.id === currentValue)) sel.value = currentValue;
}

function leaveTypeLabel(type) {
  if (!type) return "";
  const t = String(type).toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function formatDisplayDate(isoDateStr) {
  if (!isoDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoDateStr)) return isoDateStr || "";
  const [y, m, d] = isoDateStr.split("-");
  return `${d}/${m}/${y}`;
}

function escapeHtml(str) {
  if (str == null) return "";
  const s = String(str);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function populateManageForm(emp) {
  const formEl = document.getElementById("manage-employee-form");
  if (!formEl) return;
  const balances = getBalancesForEmployee(emp);
  const fmt = (n) => String(Number(n ?? 0).toFixed(2));
  document.getElementById("manage-emp-name").value = emp.name || "";
  document.getElementById("manage-emp-start").value = emp.startDisplay || "";
  document.getElementById("manage-emp-annual").value = fmt(balances.annual);
  document.getElementById("manage-emp-sick").value = fmt(balances.sick);
  const sickInput = document.getElementById("manage-emp-sick");
  sickInput.readOnly = Boolean(balances.sickNote);
  sickInput.title = balances.sickNote || "";
  document.getElementById("manage-emp-family").value = fmt(balances.family);
  document.getElementById("manage-emp-study").value = fmt(balances.study);
  document.getElementById("manage-emp-religious").value = fmt(balances.religious);
  document.getElementById("manage-emp-accrual").value = Number(balances.accrualRate).toFixed(4);
  document.getElementById("manage-emp-max-carry").value = fmt(emp.annualMaxCarryOver ?? 0);
  const countryEl = document.getElementById("manage-emp-country");
  if (countryEl) countryEl.value = emp.country || inferCountryFromName(emp.name) || "";
  formEl.style.display = "block";
  showError("manage-form-error", "");
}

// --- Validation helpers ---

/** Parse numeric input, accepting both . and , as decimal separator. */
function parseDecimal(str) {
  if (str == null || str === "") return 0;
  const s = String(str).trim().replace(",", ".");
  const n = Number(s);
  return Number.isNaN(n) ? 0 : n;
}

/** Replace comma with period in an input's value (ensures . for decimals). */
function normalizeDecimalInput(el) {
  if (!el || el.tagName !== "INPUT") return;
  const v = el.value;
  if (typeof v === "string" && v.includes(",")) {
    el.value = v.replace(/,/g, ".");
  }
}

function setLeaveDateToToday() {
  const el = document.getElementById("leave-date");
  if (!el) return;
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  el.value = `${yyyy}-${mm}-${dd}`;
}

function resetLeaveForm() {
  const empSel = document.getElementById("leave-employee");
  const typeSel = document.getElementById("leave-type");
  const daysEl = document.getElementById("leave-days");
  if (empSel) empSel.value = "";
  if (typeSel) typeSel.value = "";
  if (daysEl) daysEl.value = "";
  setLeaveDateToToday();
  showError("leave-form-error", "");
}

function resetManageSection() {
  const selectEl = document.getElementById("manage-employee-select");
  const formEl = document.getElementById("manage-employee-form");
  if (selectEl) selectEl.value = "";
  if (formEl) {
    formEl.reset();
    formEl.style.display = "none";
  }
  showError("manage-form-error", "");
}

function showError(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!msg) {
    el.style.display = "none";
    el.textContent = "";
  } else {
    el.style.display = "block";
    el.textContent = msg;
  }
}

function parseMMYY(str) {
  const trimmed = (str || "").trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^(\d{2})\/(\d{2})$/);
  if (!m) return null;
  const month = Number(m[1]);
  const yearTwoDigits = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const fullYear = 2000 + yearTwoDigits;
  return { month, year: fullYear };
}

// --- Event wiring ---

function setupEmployeeForm() {
  const form = document.getElementById("employee-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("employee-form-error", "");

    const name = document.getElementById("emp-name").value.trim();
    const startText = document.getElementById("emp-start").value.trim();
    const mmYY = parseMMYY(startText);
    const annualStart = parseDecimal(document.getElementById("emp-annual").value);
    let sickStart = parseDecimal(document.getElementById("emp-sick").value);
    const familyStart = parseDecimal(document.getElementById("emp-family").value);
    const studyStart = parseDecimal(document.getElementById("emp-study").value);
    const religiousStart = parseDecimal(document.getElementById("emp-religious").value);
    const country = document.getElementById("emp-country")?.value || inferCountryFromName(name) || "";
    const accrualInput = parseDecimal(document.getElementById("emp-accrual").value);
    const policyAccrual = getStatutoryAccrualPerMonth({ country, startDisplay: startText }, new Date());
    const accrual = round4(Math.max(accrualInput, policyAccrual));
    const annualMaxCarryOver = parseDecimal(document.getElementById("emp-max-carry").value);

    if (!name) {
      showError("employee-form-error", "Please enter an employee name.");
      return;
    }
    if (!country) {
      showError("employee-form-error", "Please select a work location (country).");
      return;
    }
    if (!mmYY) {
      showError(
        "employee-form-error",
        "Start date must be in MM/YY format, e.g. 01/26.",
      );
      return;
    }
    if (
      annualStart < 0 ||
      sickStart < 0 ||
      familyStart < 0 ||
      studyStart < 0 ||
      religiousStart < 0 ||
      accrual < 0 ||
      annualMaxCarryOver < 0
    ) {
      showError(
        "employee-form-error",
        "All leave values must be zero or positive.",
      );
      return;
    }

    const sickOpening = getSickOpeningDays({ country, name });
    if (sickOpening != null) {
      if (Math.abs(sickStart - sickOpening) > 0.001) {
        alert(
          `Sick leave opening balance set to ${sickOpening.toFixed(2)} days under this country's policy.`,
        );
      }
      sickStart = sickOpening;
    }

    const employees = await loadEmployees();
    const newEmp = createEmployee({
      name,
      country,
      startDisplay: startText,
      annualStart,
      sickStart,
      familyStart,
      studyStart,
      religiousStart,
      annualAccrualPerMonth: accrual,
      annualMaxCarryOver,
    });

    const updated = [...employees, newEmp];
    await saveEmployees(updated);
    renderEmployeesTable(updated);
    renderEmployeeSelect(updated);
    renderManageEmployeeSelect(updated);
    renderReportEmployeeSelect(updated);
    renderUserEmployeeLink(updated);
    form.reset();
    resetLeaveForm();
    resetManageSection();
  });

  const resetBtn = document.getElementById("reset-all");
  if (resetBtn) {
    resetBtn.addEventListener("click", async () => {
      if (
        !confirm(
          "This will remove all employees and history stored in this browser. Continue?",
        )
      ) {
        return;
      }
      await saveEmployees([]);
      logToServer({ action: "Clear All", employeeName: "(all employees removed)" });
      renderEmployeesTable([]);
      renderEmployeeSelect([]);
      renderManageEmployeeSelect([]);
      renderReportEmployeeSelect([]);
      renderUserEmployeeLink([]);
      resetLeaveForm();
      resetManageSection();
    });
  }
}

function isWeekendDate(d) {
  const day = d.getDay();
  return day === 0 || day === 6;
}

function toDateOnlyLocal(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function workingDaySpanLocal(startValue, days, country) {
  return leaveDaySpan(startValue, days, country);
}

function nameInitials(name) {
  return String(name || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase())
    .join("")
    .slice(0, 4);
}

function renderDashboardCalendar(employees, spans, today) {
  const grid = document.getElementById("dashboard-calendar-grid");
  if (!grid) return;
  const countries = [];
  const seenCountries = new Set();
  for (const emp of employees || []) {
    const code = countryForEmployee(emp);
    if (!code || seenCountries.has(code)) continue;
    seenCountries.add(code);
    countries.push(code);
  }
  const holidaysByDate = new Map();
  for (const code of countries) {
    for (const holiday of getPublicHolidaysForCountry(code)) {
      const list = holidaysByDate.get(holiday.date) || [];
      list.push(holiday);
      holidaysByDate.set(holiday.date, list);
    }
  }
  const leaveByDate = new Map();
  const todayIso = toIsoDateLocal(today);
  for (const span of spans || []) {
    if (span.status !== "approved" && span.status !== "pending") continue;
    if (!span.end || dateKey(span.end) < dateKey(today)) continue;
    for (const iso of span.leaveDates || []) {
      if (iso < todayIso) continue;
      const list = leaveByDate.get(iso) || [];
      list.push(span);
      leaveByDate.set(iso, list);
    }
  }
  const months = [
    new Date(today.getFullYear(), today.getMonth(), 1),
    new Date(today.getFullYear(), today.getMonth() + 1, 1),
  ];
  grid.replaceChildren();
  for (const monthStart of months) {
    grid.appendChild(buildLeaveMonth(monthStart, holidaysByDate, leaveByDate, todayIso));
  }
}

function buildLeaveMonth(monthStart, holidaysByDate, leaveByDate, todayIso) {
  const wrap = document.createElement("section");
  wrap.className = "leave-cal-month";
  const title = document.createElement("div");
  title.className = "leave-cal-month-title";
  title.textContent = monthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  wrap.appendChild(title);

  const table = document.createElement("table");
  table.className = "leave-cal-table";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  const year = monthStart.getFullYear();
  const month = monthStart.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = (monthStart.getDay() + 6) % 7;
  let row = document.createElement("tr");
  for (let i = 0; i < lead; i += 1) row.appendChild(document.createElement("td"));
  for (let day = 1; day <= daysInMonth; day += 1) {
    if (row.children.length === 7) {
      tbody.appendChild(row);
      row = document.createElement("tr");
    }
    const date = new Date(year, month, day);
    const iso = toIsoDateLocal(date);
    const holidays = holidaysByDate.get(iso) || [];
    const weekend = isWeekendDate(date);
    const amber = weekend || holidays.length > 0;
    const people = [];
    const seenNames = new Set();
    for (const span of leaveByDate.get(iso) || []) {
      if (!span.name || seenNames.has(span.name)) continue;
      seenNames.add(span.name);
      people.push(span);
    }
    const shown = people.slice(0, 3);
    const blue = shown.length > 0;
    const cell = document.createElement("td");
    cell.className = "leave-cal-day";
    if (iso === todayIso) cell.classList.add("is-today");
    const titles = [];
    if (holidays.length) {
      titles.push(
        `Public holiday — ${holidays
          .map((holiday) => `${holiday.countryName}: ${holiday.name}`)
          .join("; ")}`,
      );
    } else if (weekend) {
      titles.push("Weekend");
    }
    if (people.length) {
      titles.push(
        people
          .map((span) => `${span.name}${span.status === "pending" ? " (pending)" : ""}`)
          .join(", "),
      );
    }
    if (titles.length) cell.title = titles.join(". ");
    const codes = [...new Set(holidays.map((holiday) => holiday.country))].sort();
    const initials = shown.map((span) => nameInitials(span.name)).filter(Boolean);
    if (amber && blue) {
      cell.classList.add("is-split");
      const top = document.createElement("div");
      top.className = "leave-cal-amber";
      top.textContent = [String(day), codes.join(" ")].filter(Boolean).join(" ");
      const bottom = document.createElement("div");
      bottom.className = "leave-cal-blue";
      bottom.textContent = initials.join(" ");
      cell.appendChild(top);
      cell.appendChild(bottom);
    } else if (amber) {
      cell.classList.add("is-amber");
      const number = document.createElement("div");
      number.className = "leave-cal-num";
      number.textContent = String(day);
      cell.appendChild(number);
      if (codes.length) {
        const code = document.createElement("div");
        code.className = "leave-cal-codes";
        code.textContent = codes.join(" ");
        cell.appendChild(code);
      }
    } else if (blue) {
      cell.classList.add("is-blue");
      const number = document.createElement("div");
      number.className = "leave-cal-num";
      number.textContent = String(day);
      const who = document.createElement("div");
      who.className = "leave-cal-initials";
      who.textContent = initials.join(" ");
      cell.appendChild(number);
      cell.appendChild(who);
    } else {
      cell.textContent = String(day);
    }
    row.appendChild(cell);
  }
  while (row.children.length > 0 && row.children.length < 7) row.appendChild(document.createElement("td"));
  if (row.children.length) tbody.appendChild(row);
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

function rangesOverlapLocal(a, b) {
  if (!a || !b) return false;
  return a.start.getTime() <= b.end.getTime() && b.start.getTime() <= a.end.getTime();
}

function findLeaveClashesLocal({ employeeId, dateISO, days, country, employeeTransactions, leaveRequests }) {
  const proposed = workingDaySpanLocal(dateISO, days, country);
  if (!proposed) return [];
  const clashes = [];
  for (const tx of employeeTransactions || []) {
    if (!tx?.dateISO) continue;
    const span = workingDaySpanLocal(tx.dateISO, tx.days, country);
    if (!rangesOverlapLocal(proposed, span)) continue;
    clashes.push({
      type: tx.type,
      days: Number(tx.days) || 0,
      start: span.start,
      end: span.end,
      status: "approved",
    });
  }
  for (const req of leaveRequests || []) {
    if (!req || req.employeeId !== employeeId || req.status !== "pending") continue;
    const span = workingDaySpanLocal(req.dateISO, req.days, country);
    if (!rangesOverlapLocal(proposed, span)) continue;
    clashes.push({
      type: req.type,
      days: Number(req.days) || 0,
      start: span.start,
      end: span.end,
      status: "pending approval",
    });
  }
  return clashes;
}

function formatClashMessageLocal(clashes) {
  if (!clashes.length) return "";
  const lines = clashes.map((c) => {
    const start = formatDisplayDate(
      `${c.start.getFullYear()}-${String(c.start.getMonth() + 1).padStart(2, "0")}-${String(c.start.getDate()).padStart(2, "0")}`,
    );
    const end = formatDisplayDate(
      `${c.end.getFullYear()}-${String(c.end.getMonth() + 1).padStart(2, "0")}-${String(c.end.getDate()).padStart(2, "0")}`,
    );
    const range = start === end ? start : `${start} to ${end}`;
    return `- ${leaveTypeLabel(c.type)}: ${c.days} day(s) on ${range} (${c.status})`;
  });
  return [
    "This leave request overlaps with existing leave:",
    ...lines,
    "",
    "Please ask your manager/Exco to edit or cancel the overlapping leave, or try another date.",
  ].join("\n");
}

function setupLeaveForm() {
  const form = document.getElementById("leave-form");
  if (!form) return;

  // Default leave date to today
  const leaveDateInput = document.getElementById("leave-date");
  if (leaveDateInput) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    leaveDateInput.value = `${yyyy}-${mm}-${dd}`;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("leave-form-error", "");

    const employeeId = document.getElementById("leave-employee").value;
    const type = document.getElementById("leave-type").value;
    const days = parseDecimal(document.getElementById("leave-days").value);
    const dateStr = document.getElementById("leave-date").value;

    if (!employeeId) {
      showError("leave-form-error", "Please select an employee.");
      return;
    }
    if (!type) {
      showError("leave-form-error", "Please select a leave type.");
      return;
    }
    if (!days || days <= 0) {
      showError("leave-form-error", "Please enter a positive number of days.");
      return;
    }

    const dateISO = dateStr ? new Date(dateStr).toISOString() : new Date().toISOString();

    let employees = await loadEmployees();
    const emp = employees.find((eEmp) => eEmp.id === employeeId);
    if (!emp) {
      showError("leave-form-error", "Selected employee could not be found.");
      return;
    }

    // Prevent overdrawing beyond current balance.
    const balances = getBalancesForEmployee(emp, new Date(dateISO));
    const remaining = balances[type] ?? 0;
    if (days > remaining + 0.0001) {
      showError(
        "leave-form-error",
        `Not enough ${type} leave. Available: ${remaining.toFixed(2)} days, requested: ${days.toFixed(2)} days.`,
      );
      return;
    }

    const existingRequests = await loadLeaveRequests();
    const clashes = findLeaveClashesLocal({
      employeeId,
      dateISO,
      days,
      country: emp.country || inferCountryFromName(emp.name),
      employeeTransactions: emp.transactions || [],
      leaveRequests: existingRequests,
    });
    if (clashes.length) {
      showError("leave-form-error", formatClashMessageLocal(clashes));
      return;
    }

    try {
      const res = await fetch("/api/leave-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId, type, days, dateISO }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not submit leave request.");
      const requests = await loadLeaveRequests();
      renderLeaveRequests(requests);
      resetLeaveForm();
      alert("Leave request submitted for Exco approval.");
    } catch (err) {
      showError("leave-form-error", err.message || "Could not submit leave request.");
    }
  });
}

function setupLeaveApprovals() {
  const tbody = document.getElementById("leave-requests-tbody");
  if (!tbody) return;
  tbody.addEventListener("click", async (e) => {
    const approveBtn = e.target.closest(".btn-approve");
    const rejectBtn = e.target.closest(".btn-reject");
    const btn = approveBtn || rejectBtn;
    if (!btn) return;
    const id = btn.getAttribute("data-id");
    if (!id) return;
    const path = approveBtn ? "approve" : "reject";
    try {
      const res = await fetch(`/api/leave-requests/${id}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Could not ${path} request.`);
      const requests = await loadLeaveRequests();
      renderLeaveRequests(requests);
      const employees = await loadEmployees();
      renderEmployeesTable(employees);
      renderEmployeeSelect(employees);
      renderManageEmployeeSelect(employees);
      renderReportEmployeeSelect(employees);
      renderUserEmployeeLink(employees);
    } catch (err) {
      alert(err.message || "Action failed.");
    }
  });
}

function setupUsersAdmin() {
  const form = document.getElementById("user-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("user-form-error", "");
    const payload = {
      name: document.getElementById("user-name").value.trim(),
      email: document.getElementById("user-email").value.trim(),
      role: document.getElementById("user-role").value,
      employeeId: document.getElementById("user-employee-link").value || null,
      password: document.getElementById("user-password").value,
    };
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not create user.");
      form.reset();
      const employees = await loadEmployees();
      const userList = await loadUsers();
      renderUsers(userList, employees);
      renderUserEmployeeLink(employees);
      alert(`User created: ${data.email} (${data.role})`);
    } catch (err) {
      showError("user-form-error", err.message || "Could not create user.");
    }
  });

  const tbody = document.getElementById("users-tbody");
  if (tbody) {
    tbody.addEventListener("click", async (e) => {
      const btn = e.target.closest(".btn-reset-password");
      if (!btn) return;
      const id = btn.getAttribute("data-id");
      const email = btn.getAttribute("data-email") || "this user";
      if (!id) return;

      const custom = window.prompt(
        `Reset password for ${email}.\n\nLeave blank to auto-generate a temporary password, or type a new temporary password (min 8 characters):`,
        "",
      );
      if (custom === null) return;
      const password = custom.trim();
      if (password && password.length < 8) {
        alert("Temporary password must be at least 8 characters.");
        return;
      }

      try {
        const res = await fetch(`/api/users/${id}/reset-password`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(password ? { password } : {}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not reset password.");
        alert(
          `Password reset for ${data.user?.email || email}.\n\nTemporary password: ${data.temporaryPassword}\n\nIt was also emailed to the user (if SMTP is configured).`,
        );
      } catch (err) {
        alert(err.message || "Could not reset password.");
      }
    });
  }
}

function setupChangePassword() {
  const openBtn = document.getElementById("change-password-btn");
  const overlay = document.getElementById("password-modal-overlay");
  const form = document.getElementById("change-password-form");
  if (!openBtn || !overlay || !form) return;

  const close = () => {
    overlay.classList.remove("open");
    form.reset();
    showError("password-form-error", "");
  };

  openBtn.addEventListener("click", () => {
    showError("password-form-error", "");
    form.reset();
    overlay.classList.add("open");
  });
  document.getElementById("password-modal-close")?.addEventListener("click", close);
  document.getElementById("password-modal-cancel")?.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("password-form-error", "");
    const currentPassword = document.getElementById("pw-current").value;
    const newPassword = document.getElementById("pw-new").value;
    const confirmPassword = document.getElementById("pw-confirm").value;
    if (newPassword !== confirmPassword) {
      showError("password-form-error", "New password and confirmation do not match.");
      return;
    }
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not change password.");
      close();
      alert("Password updated.");
    } catch (err) {
      showError("password-form-error", err.message || "Could not change password.");
    }
  });
}

function setupLogout() {
  const btn = document.getElementById("logout-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login.html";
  });
}

function setupManageEmployee() {
  const selectEl = document.getElementById("manage-employee-select");
  const saveBtn = document.getElementById("manage-save-btn");
  const deleteBtn = document.getElementById("manage-delete-btn");
  const cancelBtn = document.getElementById("manage-cancel-btn");
  const formEl = document.getElementById("manage-employee-form");

  if (!selectEl) return;

  selectEl.addEventListener("change", async () => {
    const id = selectEl.value;
    if (!id) {
      if (formEl) formEl.style.display = "none";
      showError("manage-form-error", "");
      return;
    }
    const employees = await loadEmployees();
    const emp = employees.find((e) => e.id === id);
    if (emp) populateManageForm(emp);
  });

  const manageCountry = document.getElementById("manage-emp-country");
  if (manageCountry) {
    manageCountry.addEventListener("change", async () => {
      const id = selectEl.value;
      if (!id || !manageCountry.value) return;
      const employees = await loadEmployees();
      const emp = employees.find((e) => e.id === id);
      if (!emp) return;
      const preview = getSickBalance({ ...emp, country: manageCountry.value });
      const sickInput = document.getElementById("manage-emp-sick");
      if (sickInput && preview) {
        sickInput.value = preview.balance.toFixed(2);
        sickInput.title = preview.note;
        sickInput.readOnly = true;
      }
    });
  }

  const manageForm = document.getElementById("manage-employee-form");
  if (manageForm) {
    manageForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = selectEl.value;
      if (!id) return;
      showError("manage-form-error", "");

      const name = document.getElementById("manage-emp-name").value.trim();
      const startText = document.getElementById("manage-emp-start").value.trim();
      const mmYY = parseMMYY(startText);
      const userAnnual = parseDecimal(document.getElementById("manage-emp-annual").value);
      const userSick = parseDecimal(document.getElementById("manage-emp-sick").value);
      const userFamily = parseDecimal(document.getElementById("manage-emp-family").value);
      const userStudy = parseDecimal(document.getElementById("manage-emp-study").value);
      const userReligious = parseDecimal(document.getElementById("manage-emp-religious").value);
      const country = document.getElementById("manage-emp-country")?.value || inferCountryFromName(name) || "";
      const accrualInput = parseDecimal(document.getElementById("manage-emp-accrual").value);
      const annualMaxCarryOver = parseDecimal(document.getElementById("manage-emp-max-carry").value);

      if (!name) {
        showError("manage-form-error", "Please enter an employee name.");
        return;
      }
      if (!country) {
        showError("manage-form-error", "Please select a work location (country).");
        return;
      }
      if (!mmYY) {
        showError("manage-form-error", "Start date must be in MM/YY format, e.g. 01/26.");
        return;
      }
      if (
        userAnnual < 0 ||
        userSick < 0 ||
        userFamily < 0 ||
        userStudy < 0 ||
        userReligious < 0 ||
        accrualInput < 0 ||
        annualMaxCarryOver < 0
      ) {
        showError("manage-form-error", "All leave values must be zero or positive.");
        return;
      }

      try {
        const currentEmp = (await loadEmployees()).find((e) => e.id === id);
        const beforeBalances = currentEmp ? getBalancesForEmployee(currentEmp) : null;

        const result = await saveManagedEmployeeUpdate(id, {
          name,
          country,
          startDisplay: startText,
          userAnnual,
          userSick,
          userFamily,
          userStudy,
          userReligious,
          accrualInput,
          annualMaxCarryOver,
        });

        const {
          employees,
          updatedEmp,
          afterBalances,
          adjustments,
          accrual,
          annualMaxCarryOver: savedCarry,
        } = result;

        if (adjustments.length) {
          alert(adjustments.map((a) => a.message).join("\n"));
        }

        const changes = [];
        if (currentEmp && (currentEmp.name || "") !== name) {
          changes.push(`Name: ${currentEmp.name || ""} → ${name}`);
        }
        if (currentEmp && (currentEmp.startDisplay || "") !== startText) {
          changes.push(`Start date: ${currentEmp.startDisplay || ""} → ${startText}`);
        }
        if (currentEmp && (currentEmp.country || "") !== country) {
          changes.push(`Country: ${currentEmp.country || ""} → ${country}`);
        }
        if (beforeBalances && afterBalances) {
          for (const key of ["annual", "sick", "family", "study", "religious"]) {
            if (Number(beforeBalances[key]) !== Number(afterBalances[key])) {
              changes.push(
                `${key}: ${Number(beforeBalances[key]).toFixed(2)} → ${Number(afterBalances[key]).toFixed(2)}`,
              );
            }
          }
        }
        if (currentEmp && Number(currentEmp.annualAccrualPerMonth || 0) !== accrual) {
          changes.push(
            `Accrual/month: ${Number(currentEmp.annualAccrualPerMonth || 0).toFixed(2)} → ${accrual.toFixed(2)}`,
          );
        }
        if (currentEmp && Number(currentEmp.annualMaxCarryOver || 0) !== savedCarry) {
          changes.push(
            `Max carry-over: ${Number(currentEmp.annualMaxCarryOver || 0).toFixed(2)} → ${savedCarry.toFixed(2)}`,
          );
        }
        if (!changes.length) changes.push("Profile saved with no numeric/name field differences detected.");

        if (currentUser?.role === "exco") {
          try {
            const notifyRes = await fetch("/api/employees/profile-updated-notify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                employeeId: id,
                changes,
                balances: afterBalances
                  ? {
                      annual: afterBalances.annual.toFixed(2),
                      sick: afterBalances.sick.toFixed(2),
                      family: afterBalances.family.toFixed(2),
                      study: afterBalances.study.toFixed(2),
                      religious: afterBalances.religious.toFixed(2),
                      accrual: accrual.toFixed(2),
                      maxCarry: savedCarry.toFixed(2),
                    }
                  : null,
              }),
            });
            const notifyData = await notifyRes.json();
            if (!notifyRes.ok) {
              alert(
                "Profile saved, but email notification failed: " +
                  (notifyData.error || "unknown error") +
                  ". Ensure the employee has a linked user email.",
              );
            }
          } catch (err) {
            alert("Profile saved, but email notification could not be sent.");
          }
        }

        logToServer({
          action: "Updated",
          employeeName: name,
          startDate: startText,
          annual: afterBalances ? afterBalances.annual : userAnnual,
          sick: userSick,
          family: userFamily,
          study: userStudy,
          religious: userReligious,
          accrual,
        });
        renderEmployeesTable(employees);
        renderEmployeeSelect(employees);
        renderManageEmployeeSelect(employees);
        renderReportEmployeeSelect(employees);
        renderUserEmployeeLink(employees);
        if (updatedEmp) {
          const sel = document.getElementById("manage-employee-select");
          if (sel) sel.value = updatedEmp.id;
          populateManageForm(updatedEmp);
        } else {
          resetManageSection();
        }
      } catch (err) {
        showError("manage-form-error", err.message || "Could not save employee.");
      }
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      location.reload();
    });
  }

  if (deleteBtn) {
    deleteBtn.addEventListener("click", async () => {
      if (currentUser?.role !== "admin") {
        alert("Only Admin can delete employees.");
        return;
      }
      const id = selectEl.value;
      if (!id) return;
      const employees = await loadEmployees();
      const emp = employees.find((e) => e.id === id);
      const name = emp ? emp.name : "this employee";
      if (!confirm(`Delete ${name}? This cannot be undone.`)) return;

      const updated = deleteEmployee(employees, id);
      await saveEmployees(updated);
      logToServer({
        action: "Deleted",
        employeeName: emp?.name || "",
        startDate: emp?.startDisplay || "",
        annual: emp?.annualStart,
        sick: emp?.sickStart,
        family: emp?.familyStart,
        study: emp?.studyStart,
        religious: emp?.religiousStart,
        accrual: emp?.annualAccrualPerMonth,
      });
      renderEmployeesTable(updated);
      renderEmployeeSelect(updated);
      renderManageEmployeeSelect(updated);
      renderReportEmployeeSelect(updated);
      renderUserEmployeeLink(updated);
      resetManageSection();
    });
  }
}

const REPORT_MIN_DATE = "2026-01-01";

function setupReporting() {
  const employeeSelect = document.getElementById("report-employee-select");
  const startInput = document.getElementById("report-start-date");
  const endInput = document.getElementById("report-end-date");
  const generateBtn = document.getElementById("report-generate-btn");
  const errorEl = document.getElementById("report-error");
  const overlay = document.getElementById("report-modal-overlay");
  const titleEl = document.getElementById("report-modal-title");
  const tbody = document.getElementById("report-results-tbody");
  const saveBtn = document.getElementById("report-save-file-btn");
  const closeBtn = document.getElementById("report-modal-close");
  const closeBtn2 = document.getElementById("report-modal-close-btn");

  function showReportError(msg) {
    if (!errorEl) return;
    errorEl.textContent = msg || "";
    errorEl.style.display = msg ? "block" : "none";
  }

  function openReportModal(employeeName, startStr, endStr, rows) {
    if (!overlay || !titleEl || !tbody) return;
    titleEl.textContent = `Leave report: ${employeeName} (${startStr} – ${endStr})`;
    tbody.innerHTML = "";
    for (const row of rows) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${escapeHtml(row.leaveType)}</td><td>${escapeHtml(String(row.days))}</td><td>${escapeHtml(row.firstDay)}</td>`;
      tbody.appendChild(tr);
    }
    overlay.classList.add("open");
    overlay._reportRows = rows;
    overlay._reportMeta = { employeeName, startStr, endStr };
  }

  function closeReportModal() {
    if (overlay) overlay.classList.remove("open");
  }

  if (generateBtn && employeeSelect && startInput && endInput) {
    generateBtn.addEventListener("click", async () => {
      showReportError("");
      const empId = employeeSelect.value?.trim();
      const startRaw = startInput.value?.trim();
      const endRaw = endInput.value?.trim();
      if (!empId) {
        showReportError("Please select an employee.");
        return;
      }
      if (!startRaw) {
        showReportError("Please select a start date.");
        return;
      }
      if (!endRaw) {
        showReportError("Please select an end date.");
        return;
      }
      if (startRaw < REPORT_MIN_DATE) {
        showReportError("Start date cannot be earlier than 1 January 2026.");
        return;
      }
      if (endRaw < startRaw) {
        showReportError("End date must be on or after the start date.");
        return;
      }
      const employees = await loadEmployees();
      const emp = employees.find((e) => e.id === empId);
      if (!emp) {
        showReportError("Selected employee not found.");
        return;
      }
      const transactions = emp.transactions || [];
      const startDate = new Date(startRaw + "T00:00:00");
      const endDate = new Date(endRaw + "T23:59:59");
      const rows = [];
      for (const t of transactions) {
        const d = t.dateISO ? new Date(t.dateISO) : null;
        if (!d || isNaN(d.getTime())) continue;
        if (d < startDate || d > endDate) continue;
        const days = t.days != null ? Number(t.days) : 0;
        const dateStr = t.dateISO ? t.dateISO.slice(0, 10) : "";
        const displayDate = dateStr ? formatDisplayDate(dateStr) : dateStr;
        rows.push({
          leaveType: leaveTypeLabel(t.type),
          days,
          firstDay: displayDate,
          dateISO: dateStr,
        });
      }
      rows.sort((a, b) => (a.dateISO || "").localeCompare(b.dateISO || ""));
      const startStr = formatDisplayDate(startRaw);
      const endStr = formatDisplayDate(endRaw);
      openReportModal(emp.name, startStr, endStr, rows);
    });
  }

  if (saveBtn && overlay) {
    saveBtn.addEventListener("click", () => {
      const rows = overlay._reportRows;
      const meta = overlay._reportMeta;
      if (!rows || !meta) return;
      const headers = ["Leave type", "Days taken", "First day of leave"];
      const lines = [headers.join(",")];
      for (const row of rows) {
        const cells = [
          `"${String(row.leaveType).replace(/"/g, '""')}"`,
          String(row.days),
          `"${String(row.firstDay).replace(/"/g, '""')}"`,
        ];
        lines.push(cells.join(","));
      }
      const csv = lines.join("\r\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const name = `leave-report-${(meta.employeeName || "employee").replace(/\s+/g, "-")}-${meta.startStr.replace(/\//g, "-")}-to-${meta.endStr.replace(/\//g, "-")}.csv`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  }

  if (closeBtn) closeBtn.addEventListener("click", closeReportModal);
  if (closeBtn2) closeBtn2.addEventListener("click", closeReportModal);
  if (overlay) {
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeReportModal();
    });
  }
}

function setupDecimalInputs() {
  const decimalInputIds = [
    "emp-annual", "emp-sick", "emp-family", "emp-study", "emp-religious", "emp-accrual", "emp-max-carry",
    "leave-days",
    "manage-emp-annual", "manage-emp-sick", "manage-emp-family", "manage-emp-study",
    "manage-emp-religious", "manage-emp-accrual", "manage-emp-max-carry",
  ];
  for (const id of decimalInputIds) {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", () => normalizeDecimalInput(el));
      el.addEventListener("blur", () => normalizeDecimalInput(el));
      el.addEventListener("paste", () => setTimeout(() => normalizeDecimalInput(el), 0));
      el.setAttribute("inputmode", "decimal");
      el.setAttribute("lang", "en");
    }
  }
}

function setupCountryFields() {
  const options = getCountryOptions();
  const selects = [
    document.getElementById("emp-country"),
    document.getElementById("manage-emp-country"),
  ].filter(Boolean);

  for (const sel of selects) {
    sel.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select country";
    sel.appendChild(placeholder);
    for (const opt of options) {
      const el = document.createElement("option");
      el.value = opt.code;
      el.textContent = opt.label;
      sel.appendChild(el);
    }
  }

  const empCountry = document.getElementById("emp-country");
  const empAccrual = document.getElementById("emp-accrual");
  const empStart = document.getElementById("emp-start");
  const empName = document.getElementById("emp-name");

  function syncCreateAccrualFromPolicy() {
    if (!empCountry || !empAccrual) return;
    const country = empCountry.value;
    if (!country) return;
    const startText = empStart?.value?.trim() || "";
    const rate = getStatutoryAccrualPerMonth(
      { country, startDisplay: startText },
      new Date(),
    );
    empAccrual.value = String(Math.round((rate + Number.EPSILON) * 10000) / 10000);
    const sickOpening = getSickOpeningDays({ country, name: empName?.value?.trim() || "" });
    const empSick = document.getElementById("emp-sick");
    if (empSick && sickOpening != null) {
      empSick.value = sickOpening.toFixed(2);
      empSick.readOnly = true;
    }
  }

  if (empCountry) {
    empCountry.addEventListener("change", syncCreateAccrualFromPolicy);
  }
  if (empStart) {
    empStart.addEventListener("change", syncCreateAccrualFromPolicy);
    empStart.addEventListener("blur", syncCreateAccrualFromPolicy);
  }
  if (empName) {
    empName.addEventListener("blur", () => {
      if (!empCountry?.value) {
        const inferred = inferCountryFromName(empName.value.trim());
        if (inferred) {
          empCountry.value = inferred;
          syncCreateAccrualFromPolicy();
        }
      }
    });
  }
}

function setupPolicyLinks() {
  const links = getPolicyDocumentLinks();
  const jsonLink = document.getElementById("policy-json-link");
  const docLink = document.getElementById("policy-doc-link");
  const versionEl = document.getElementById("policy-version-label");

  if (jsonLink) {
    jsonLink.href = links.json;
    jsonLink.title = `${links.title} (machine-readable rules)`;
  }
  if (docLink) {
    docLink.href = links.document;
    docLink.title = links.title;
  }
  if (versionEl) {
    versionEl.textContent = `Policy v${links.version}`;
  }
}

async function ensurePolicyMigration() {
  const employees = await loadEmployees();
  const { employees: migrated, changed } = migrateEmployeesToPolicies(employees);
  if (changed) {
    await saveEmployees(migrated);
    logToServer({
      action: "Policy Migration",
      employeeName: `${migrated.length} employees updated to country leave policy`,
    });
    return migrated;
  }
  return employees;
}

// --- Boot ---

document.addEventListener("DOMContentLoaded", async () => {
  const user = await fetchCurrentUser();
  if (!user) return;

  try {
    await initLeavePolicies();
  } catch (err) {
    alert(
      "Could not load leave policy configuration. Check that policy/annual-leave-policy.json is available.\n\n" +
        (err.message || err),
    );
    return;
  }

  const brand = await loadBrandConfig();
  applyBrand(brand);
  applyRoleVisibility(user);
  setupAppNav();
  setupLogout();
  setupChangePassword();
  setupPolicyLinks();
  setupCountryFields();
  renderCurrentDate();

  await loadTeamCalendar();
  const employees = await ensurePolicyMigration();
  renderEmployeesTable(employees);
  renderEmployeeSelect(employees);
  renderManageEmployeeSelect(employees);
  renderReportEmployeeSelect(employees);
  renderUserEmployeeLink(employees);

  const requests = await loadLeaveRequests();
  renderLeaveRequests(requests);

  if (user.role === "admin") {
    const userList = await loadUsers();
    renderUsers(userList, employees);
  }

  setupEmployeeForm();
  setupLeaveForm();
  setupLeaveApprovals();
  setupUsersAdmin();
  setupManageEmployee();
  setupReporting();
  setupDecimalInputs();
  setupExportImport();
});

function setupExportImport() {
  const exportBtn = document.getElementById("export-data-btn");
  const importBtn = document.getElementById("import-data-btn");
  const fileInput = document.getElementById("import-file-input");

  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      exportEmployees();
    });
  }

  if (importBtn && fileInput) {
    importBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const data = JSON.parse(reader.result);
          const employees = Array.isArray(data.employees) ? data.employees : Array.isArray(data) ? data : null;
          if (!employees) {
            alert("Invalid backup file. Expected JSON with an 'employees' array.");
            return;
          }
          if (!confirm(`Import ${employees.length} employee(s)? This will replace all current data.`)) {
            return;
          }
          if (await importEmployees(employees)) {
            logToServer({
              action: "Import",
              employeeName: `${employees.length} employees restored`,
            });
            renderEmployeesTable(employees);
            renderEmployeeSelect(employees);
            renderManageEmployeeSelect(employees);
            renderReportEmployeeSelect(employees);
            renderUserEmployeeLink(employees);
            resetLeaveForm();
            resetManageSection();
            alert("Import complete. " + employees.length + " employee(s) restored.");
          } else {
            alert("Import failed. The file may be corrupted or invalid.");
          }
        } catch (err) {
          alert("Could not read file: " + (err.message || "Invalid JSON"));
        }
        fileInput.value = "";
      };
      reader.readAsText(file);
    });
  }
}

