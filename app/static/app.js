/* Rampart — payment review desk frontend.
 * Strictly CSP-safe (no inline handlers), escapes all dynamic HTML, and mirrors
 * app/risk.py scoring exactly for the live payment preview.
 */

(function () {
  "use strict";

  // ------------------------------------------------------------------ constants
  const REVIEW_THRESHOLD = 40;
  const LOCK_THRESHOLD = 70;
  const HIGH_VALUE_CENTS = 250_000;
  const ELEVATED_VALUE_CENTS = 100_000;
  const MAX_AMOUNT_CENTS = 5_000_000;
  const NEW_DEVICE_OPTION = "__new_device__";
  const API = "/api";

  const STATUS_LABELS = {
    open: "Open",
    in_review: "In review",
    cleared: "Approved",
    settled: "Sent",
    active: "Active",
    declined: "Declined",
    fraud_confirmed: "Confirmed fraud",
    on_hold: "On hold",
  };

  const VIEW_LABELS = {
    desk: "Review desk",
    cases: "Case queue",
    accounts: "Accounts",
    activity: "Audit trail",
  };

  const STATE = {
    accounts: [],
    cases: [],
    allCases: [],
    transfers: [],
    overview: null,
    view: "desk",
    caseFilter: "all",
    activeCaseId: null,
    activeCaseData: null,
    lastFocusedEl: null,
    selectedAmountCents: null,
    actionContext: null,
  };

  // ------------------------------------------------------------------ DOM refs
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const navItems = $$(".nav-item");
  const navOpenCount = $("#nav-open-count");
  const pageCrumb = $("#page-crumb");
  const utcClock = $("#utc-clock");
  const sidebarScrim = $("#sidebar-scrim");
  const menuButton = $("#menu-button");
  const sidebarReset = $("#sidebar-reset");
  const newPaymentButton = $("#new-payment-button");

  const heroDate = $("#hero-date");
  const heroSummary = $("#hero-summary");
  const metricsGrid = $("#metrics-grid");
  const attentionList = $("#attention-list");
  const recentCases = $("#recent-cases");

  const composerPanel = $("#composer-panel");
  const paymentForm = $("#payment-form");
  const payAccount = $("#pay-account");
  const payAccountHint = $("#pay-account-hint");
  const recipientChips = $("#recipient-chips");
  const payRecipientName = $("#pay-recipient-name");
  const payRecipientRef = $("#pay-recipient-ref");
  const payAmount = $("#pay-amount");
  const amountPresets = $$(".amount-presets button[data-amount]");
  const scenarioButtons = $$("[data-scenario]");
  const payDevice = $("#pay-device");
  const payNewDeviceWrap = $("#pay-new-device-wrap");
  const payNewDevice = $("#pay-new-device");
  const payNote = $("#pay-note");
  const riskPreview = $("#risk-preview");
  const paySubmit = $("#pay-submit");
  const paySubmitLabel = $("#pay-submit-label");
  const payClear = $("#pay-clear");
  const payError = $("#pay-error");

  const caseFilters = $$("#case-filters button[data-filter]");
  const queueCount = $("#queue-count");
  const caseList = $("#case-list");

  const accountsGrid = $("#accounts-grid");

  const refreshAudit = $("#refresh-audit");
  const auditList = $("#audit-list");

  const drawerScrim = $("#drawer-scrim");
  const caseDrawer = $("#case-drawer");
  const drawerContent = $("#drawer-content");

  const actionDialog = $("#action-dialog");
  const actionForm = $("#action-form");
  const actionKicker = $("#action-kicker");
  const actionTitle = $("#action-title");
  const actionDescription = $("#action-description");
  const actionSummary = $("#action-summary");
  const actionModeInput = $("#action-mode");
  const actionTargetInput = $("#action-target");
  const actionReviewerField = $("#action-reviewer-field");
  const actionReviewer = $("#action-reviewer");
  const actionNoteField = $("#action-note-field");
  const actionNoteLabel = $("#action-note-label");
  const actionNoteHint = $("#action-note-hint");
  const actionNote = $("#action-note");
  const actionError = $("#action-error");
  const actionConfirm = $("#action-confirm");

  const resultDialog = $("#result-dialog");
  const resultKicker = $("#result-kicker");
  const resultTitle = $("#result-title");
  const resultBody = $("#result-body");
  const resultFoot = $("#result-foot");

  const toastRegion = $("#toast-region");

  // ------------------------------------------------------------------ helpers
  function money(cents) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format((Number(cents) || 0) / 100);
  }

  function esc(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] || String(status || "").replace(/_/g, " ");
  }

  function bandClass(band) {
    return "band-" + (band === "elevated" || band === "high" ? band : "low");
  }

  function bandLabel(band) {
    if (band === "high") return "Lock";
    if (band === "elevated") return "Review";
    return "Clear";
  }

  function scoreClass(score) {
    const clamped = Math.max(0, Math.min(100, Number(score) || 0));
    return "score-" + Math.round(clamped / 5) * 5;
  }

  function safeStatusClass(status) {
    return STATUS_LABELS[status] ? status : "open";
  }

  function formatDate(dt) {
    const d = new Date(dt);
    if (Number.isNaN(d.getTime())) return String(dt || "");
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function formatDateTime(dt) {
    const d = new Date(dt);
    if (Number.isNaN(d.getTime())) return String(dt || "");
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function debounce(fn, ms) {
    let timer;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  async function apiJson(path, { method = "GET", body } = {}) {
    const opts = { method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(API + path, opts);
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_err) {
        data = null;
      }
    }
    if (!res.ok) {
      const err = (data && data.error) || {
        code: "http_error",
        message: res.statusText || "Request failed",
        details: {},
      };
      const error = new Error(err.message || "Request failed");
      error.status = res.status;
      error.code = err.code;
      error.details = err.details || {};
      throw error;
    }
    return data;
  }

  function toast(message, { kind = "info", duration = 3400 } = {}) {
    const el = document.createElement("div");
    el.className = "toast" + (kind === "error" ? " error" : "");
    const iconPath =
      kind === "error"
        ? '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle><path d="M12 8v5M12 16h.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>'
        : '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>';
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + iconPath + "</svg><div>" + esc(message) + "</div>";
    toastRegion.appendChild(el);
    const timer = setTimeout(() => dismissToast(el), duration);
    el.addEventListener("click", () => {
      clearTimeout(timer);
      dismissToast(el);
    });
  }

  function dismissToast(el) {
    el.classList.add("is-leaving");
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 190);
  }

  function updateNavBadge(openCount) {
    const n = Number(openCount) || 0;
    navOpenCount.textContent = String(n);
    navOpenCount.hidden = n <= 0;
  }

  // ------------------------------------------------------------------ navigation
  function setSidebarOpen(open) {
    document.body.classList.toggle("sidebar-open", open);
    sidebarScrim.hidden = !open;
    menuButton.setAttribute("aria-expanded", String(open));
  }

  function showView(name, { focusComposer = false } = {}) {
    const targetName = VIEW_LABELS[name] ? name : "desk";
    STATE.view = targetName;
    $$(".view").forEach((panel) => {
      panel.hidden = panel.dataset.viewPanel !== targetName;
    });

    navItems.forEach((item) => {
      const active = item.dataset.view === targetName;
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });

    pageCrumb.textContent = VIEW_LABELS[targetName];
    if (window.innerWidth <= 900) setSidebarOpen(false);
    if (!focusComposer) window.scrollTo({ top: 0, behavior: "auto" });

    if (targetName === "desk") {
      loadDesk().then(() => {
        if (focusComposer) focusPaymentComposer();
      });
    } else if (targetName === "cases") {
      loadCases(STATE.caseFilter);
    } else if (targetName === "accounts") {
      loadAccounts();
    } else if (targetName === "activity") {
      loadAudit();
    }
  }

  function focusPaymentComposer() {
    composerPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => {
      payAccount.focus();
    }, 120);
  }

  menuButton.addEventListener("click", () => {
    setSidebarOpen(!document.body.classList.contains("sidebar-open"));
  });
  sidebarScrim.addEventListener("click", () => setSidebarOpen(false));

  navItems.forEach((item) => {
    item.addEventListener("click", () => showView(item.dataset.view));
  });

  newPaymentButton.addEventListener("click", () => {
    if (STATE.view !== "desk") showView("desk", { focusComposer: true });
    else focusPaymentComposer();
  });

  // ------------------------------------------------------------------ clock
  function tickClock() {
    const now = new Date();
    utcClock.textContent = now.toISOString().slice(11, 19) + " UTC";
    heroDate.textContent = now.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }
  tickClock();
  setInterval(tickClock, 1000);

  // ------------------------------------------------------------------ risk preview (mirrors app/risk.py)
  function assessTransferJS({ amountCents, balanceCents, recipientKnown, deviceKnown, recentCount, now }) {
    const factors = [];

    if (!recipientKnown) {
      factors.push({
        code: "new_recipient",
        label: "First-time recipient",
        detail: "This recipient is not in the account's saved recipient list.",
        points: 25,
      });
    }

    if (!deviceKnown) {
      factors.push({
        code: "new_device",
        label: "Unrecognized device",
        detail: "This device has not been seen on the account before.",
        points: 20,
      });
    }

    if (amountCents >= HIGH_VALUE_CENTS) {
      factors.push({
        code: "high_value",
        label: "High-value transfer",
        detail: money(amountCents) + " meets the $2,500 high-value tier.",
        points: 25,
      });
    } else if (amountCents >= ELEVATED_VALUE_CENTS) {
      factors.push({
        code: "elevated_amount",
        label: "Elevated amount",
        detail: money(amountCents) + " meets the $1,000 review tier.",
        points: 10,
      });
    }

    if (balanceCents > 0 && amountCents * 100 >= balanceCents * 60) {
      const share = Math.round((amountCents * 100) / balanceCents);
      factors.push({
        code: "balance_drain",
        label: "Balance drain",
        detail: "Uses " + share + "% of the available balance (60% threshold).",
        points: 20,
      });
    }

    if (recentCount >= 2) {
      factors.push({
        code: "velocity_24h",
        label: "Rapid outgoing activity",
        detail: recentCount + " other outgoing payments in the previous 24 hours.",
        points: 15,
      });
    }

    if (now.getUTCHours() < 6) {
      factors.push({
        code: "overnight",
        label: "Overnight authorization",
        detail: "Submitted at " + now.toISOString().slice(11, 16) + " UTC, inside the 00:00–05:59 window.",
        points: 10,
      });
    }

    const score = Math.min(100, factors.reduce((sum, factor) => sum + factor.points, 0));
    let band = "low";
    let decision = "allow";
    if (score >= LOCK_THRESHOLD) {
      band = "high";
      decision = "lock";
    } else if (score >= REVIEW_THRESHOLD) {
      band = "elevated";
      decision = "review";
    }
    return { score, band, decision, factors };
  }

  function renderEmptyRiskPreview(message) {
    riskPreview.className = "risk-preview";
    riskPreview.innerHTML =
      '<div class="preview-gauge score-0"><div class="preview-gauge-inner"><strong>—</strong><span>score</span></div></div>' +
      '<div class="preview-copy">' +
      '<div class="preview-title"><strong>Live risk preview</strong></div>' +
      '<div class="preview-factors"></div>' +
      '<p class="preview-hint">' + esc(message || "Fill in the recipient, amount, and device to preview the deterministic score before submitting.") + "</p>" +
      "</div>";
  }

  function renderRiskPreview(result, account) {
    const { score, band, decision, factors } = result;
    const decisionLabels = {
      allow: "Settles immediately",
      review: "Pauses for review",
      lock: "Account locked",
    };

    let hint =
      decision === "allow"
        ? "Score is under 40: payment settles right away without opening a case."
        : decision === "review"
          ? "Score is 40–69: payment pauses for callback review; the account stays open."
          : "Score is 70+: payment pauses and a SQLite hold blocks all outgoing money.";

    if (account && account.on_hold) {
      hint = "Note: " + account.owner_name + "'s account is currently on hold. Submitting will be blocked (HTTP 423) and recorded on the open case.";
    }

    const chips = factors.length
      ? factors
          .map(
            (factor) =>
              '<span class="factor-chip" title="' +
              esc(factor.detail) +
              '">' +
              esc(factor.label) +
              " <b>+" +
              esc(factor.points) +
              "</b></span>"
          )
          .join("")
      : '<span class="factor-chip">No risk factors triggered <b>+0</b></span>';

    riskPreview.className = "risk-preview " + bandClass(band);
    riskPreview.innerHTML =
      '<div class="preview-gauge ' +
      scoreClass(score) +
      '"><div class="preview-gauge-inner"><strong>' +
      score +
      "</strong><span>/100</span></div></div>" +
      '<div class="preview-copy">' +
      '<div class="preview-title"><strong>' +
      esc(bandLabel(band)) +
      '</strong><span class="band-badge ' +
      esc(band) +
      '">' +
      esc(decisionLabels[decision]) +
      "</span></div>" +
      '<div class="preview-factors">' +
      chips +
      "</div>" +
      '<p class="preview-hint">' +
      esc(hint) +
      "</p></div>";
  }

  function parseAmount(raw) {
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed.startsWith("-")) return null;
    const cleaned = trimmed.replace(/[$,\s]/g, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
    const dollars = Number(cleaned);
    if (!Number.isFinite(dollars) || dollars <= 0) return null;
    return Math.round(dollars * 100);
  }

  function formatAmountInput(cents) {
    if (cents === null || cents === undefined) return "";
    return (cents / 100).toFixed(2);
  }

  function getSelectedDeviceId() {
    if (payDevice.value === NEW_DEVICE_OPTION) {
      return payNewDevice.value.trim();
    }
    return payDevice.value.trim();
  }

  function countRecentTransfers24h(accountId, now) {
    const cutoffMs = now.getTime() - 24 * 60 * 60 * 1000;
    return STATE.transfers.filter((tr) => {
      if (tr.account_id !== accountId || tr.status === "declined") return false;
      const createdMs = Date.parse(tr.created_at);
      return Number.isFinite(createdMs) && createdMs >= cutoffMs && createdMs <= now.getTime();
    }).length;
  }

  function recomputePreview() {
    const accountId = payAccount.value;
    const recipientRef = payRecipientRef.value.trim().toLowerCase();
    const deviceId = getSelectedDeviceId();
    const amountCents = parseAmount(payAmount.value);
    STATE.selectedAmountCents = amountCents;

    if (!accountId || !amountCents) {
      renderEmptyRiskPreview("Enter an amount and choose a recipient and device to preview the score.");
      return;
    }

    const account = STATE.accounts.find((acc) => acc.id === accountId);
    if (!account) {
      renderEmptyRiskPreview("Select a fictional account to preview its risk score.");
      return;
    }

    if (amountCents > account.balance_cents) {
      renderEmptyRiskPreview(
        "Amount exceeds " +
          account.owner_name +
          "'s available balance of " +
          money(account.balance_cents) +
          ". Lower the amount to preview or send."
      );
      return;
    }

    const now = new Date();
    const recipientKnown =
      recipientRef.length >= 3 &&
      account.known_recipients.some((rec) => rec.recipient_ref.toLowerCase() === recipientRef);
    const deviceKnown =
      Boolean(deviceId) &&
      payDevice.value !== NEW_DEVICE_OPTION &&
      account.known_devices.some((dev) => dev.device_id === deviceId);
    const recentCount = countRecentTransfers24h(accountId, now);

    const result = assessTransferJS({
      amountCents,
      balanceCents: account.balance_cents,
      recipientKnown,
      deviceKnown,
      recentCount,
      now,
    });
    renderRiskPreview(result, account);
  }

  const recomputePreviewDebounced = debounce(recomputePreview, 80);

  // ------------------------------------------------------------------ composer controls
  function populateAccountSelect(preserveId) {
    const previous = preserveId || payAccount.value;
    payAccount.innerHTML = "";
    STATE.accounts.forEach((acc) => {
      const opt = document.createElement("option");
      opt.value = acc.id;
      opt.textContent =
        acc.owner_name +
        " · " +
        money(acc.balance_cents) +
        (acc.on_hold ? " (on hold)" : "");
      payAccount.appendChild(opt);
    });

    if (previous && STATE.accounts.some((acc) => acc.id === previous)) {
      payAccount.value = previous;
    } else {
      const activeAccount = STATE.accounts.find((acc) => !acc.on_hold) || STATE.accounts[0];
      if (activeAccount) payAccount.value = activeAccount.id;
    }
    syncComposerForAccount();
  }

  function syncComposerForAccount(preferredDeviceId) {
    const acc = STATE.accounts.find((item) => item.id === payAccount.value);
    if (!acc) {
      payAccountHint.textContent = "";
      payAccountHint.classList.remove("warn");
      recipientChips.hidden = true;
      payDevice.innerHTML = "";
      payNewDeviceWrap.hidden = true;
      renderEmptyRiskPreview("Accounts could not be loaded.");
      return;
    }

    if (acc.on_hold) {
      payAccountHint.textContent =
        "This account is on hold — trying to send a payment will be blocked by the database rule and logged on the open case.";
      payAccountHint.classList.add("warn");
    } else {
      payAccountHint.textContent =
        acc.email + " · " + money(acc.balance_cents) + " fake balance · " + acc.open_cases + " open case(s)";
      payAccountHint.classList.remove("warn");
    }

    renderSavedRecipients(acc);
    populateDeviceSelect(acc, preferredDeviceId);
    recomputePreview();
  }

  function populateDeviceSelect(account, preferredDeviceId) {
    const previous = preferredDeviceId || payDevice.value;
    payDevice.innerHTML = "";

    (account.known_devices || []).forEach((dev) => {
      const opt = document.createElement("option");
      opt.value = dev.device_id;
      opt.textContent = dev.label + " (recognized)";
      payDevice.appendChild(opt);
    });

    const newOpt = document.createElement("option");
    newOpt.value = NEW_DEVICE_OPTION;
    newOpt.textContent = "Other / unrecognized device (+20)";
    payDevice.appendChild(newOpt);

    if (previous === NEW_DEVICE_OPTION) {
      payDevice.value = NEW_DEVICE_OPTION;
    } else if (previous && (account.known_devices || []).some((d) => d.device_id === previous)) {
      payDevice.value = previous;
    } else if (account.known_devices && account.known_devices.length) {
      payDevice.value = account.known_devices[0].device_id;
    } else {
      payDevice.value = NEW_DEVICE_OPTION;
    }
    syncNewDeviceField();
  }

  function syncNewDeviceField() {
    const isNew = payDevice.value === NEW_DEVICE_OPTION;
    payNewDeviceWrap.hidden = !isNew;
    if (isNew && !payNewDevice.value.trim()) {
      payNewDevice.value = "dev_unknown_4417";
    }
  }

  function renderSavedRecipients(account) {
    recipientChips.innerHTML = "";
    if (!account || !account.known_recipients || !account.known_recipients.length) {
      recipientChips.hidden = true;
      return;
    }
    recipientChips.hidden = false;
    const currentRef = payRecipientRef.value.trim().toLowerCase();
    account.known_recipients.forEach((rec) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = rec.recipient_ref.toLowerCase() === currentRef ? "is-selected" : "";
      chip.textContent = rec.display_name + " (saved)";
      chip.title = rec.recipient_ref;
      chip.addEventListener("click", () => {
        payRecipientName.value = rec.display_name;
        payRecipientRef.value = rec.recipient_ref;
        $$("#recipient-chips button").forEach((btn) => btn.classList.remove("is-selected"));
        chip.classList.add("is-selected");
        recomputePreview();
      });
      recipientChips.appendChild(chip);
    });
  }

  function applyScenario(kind) {
    payError.hidden = true;
    const unlocked = STATE.accounts.filter((acc) => !acc.on_hold);
    const pickAccount = (preferredId, minCents) =>
      unlocked.find((acc) => acc.id === preferredId && acc.balance_cents >= minCents) ||
      unlocked.find((acc) => acc.balance_cents >= minCents) ||
      unlocked[0] ||
      STATE.accounts[0];

    if (!STATE.accounts.length) return;

    if (kind === "clear") {
      const target =
        unlocked.find((acc) => acc.id === "acct_priya" && acc.known_recipients.length && acc.balance_cents >= 25000) ||
        unlocked.find((acc) => acc.known_recipients.length && acc.balance_cents >= 25000) ||
        pickAccount("acct_priya", 25000);
      payAccount.value = target.id;
      const saved = target.known_recipients[0];
      syncComposerForAccount(target.known_devices[0] && target.known_devices[0].device_id);
      payRecipientName.value = saved ? saved.display_name : "Saffron Supply Co.";
      payRecipientRef.value = saved ? saved.recipient_ref : "billing@saffron.example.test";
      payAmount.value = "250.00";
      payNote.value = "Routine practice payment";
      renderSavedRecipients(target);
    } else if (kind === "review") {
      const target = pickAccount("acct_omar", 190000);
      payAccount.value = target.id;
      syncComposerForAccount(target.known_devices[0] && target.known_devices[0].device_id);
      payRecipientName.value = "Harbor Logistics";
      payRecipientRef.value = "pay@harbor-logistics.example";
      payAmount.value = "1900.00";
      payNote.value = "Practice review-tier invoice";
      renderSavedRecipients(target);
    } else if (kind === "lock") {
      const target = pickAccount("acct_priya", 320000);
      payAccount.value = target.id;
      syncComposerForAccount(NEW_DEVICE_OPTION);
      payDevice.value = NEW_DEVICE_OPTION;
      syncNewDeviceField();
      payNewDevice.value = "dev_unknown_demo_99";
      payRecipientName.value = "Northstar Exchange";
      payRecipientRef.value = "funding@northstar-demo.example";
      payAmount.value = "3200.00";
      payNote.value = "Practice lock-tier transfer";
      renderSavedRecipients(target);
    }
    amountPresets.forEach((btn) => btn.classList.remove("is-selected"));
    recomputePreview();
    toast("Example loaded. Check the live score below, then submit.");
  }

  payAccount.addEventListener("change", () => syncComposerForAccount());
  payDevice.addEventListener("change", () => {
    syncNewDeviceField();
    recomputePreview();
  });

  payAmount.addEventListener("input", recomputePreviewDebounced);
  payAmount.addEventListener("blur", () => {
    const cents = parseAmount(payAmount.value);
    if (cents !== null) payAmount.value = formatAmountInput(cents);
    recomputePreview();
  });

  [payRecipientName, payRecipientRef, payNewDevice].forEach((input) => {
    input.addEventListener("input", () => {
      if (input === payRecipientRef) {
        const acc = STATE.accounts.find((a) => a.id === payAccount.value);
        if (acc) renderSavedRecipients(acc);
      }
      recomputePreviewDebounced();
    });
  });

  amountPresets.forEach((btn) => {
    btn.addEventListener("click", () => {
      amountPresets.forEach((b) => b.classList.remove("is-selected"));
      btn.classList.add("is-selected");
      const dollars = Number(btn.dataset.amount);
      const cents = Math.round(dollars * 100);
      STATE.selectedAmountCents = cents;
      payAmount.value = formatAmountInput(cents);
      recomputePreview();
    });
  });

  scenarioButtons.forEach((btn) => {
    btn.addEventListener("click", () => applyScenario(btn.dataset.scenario));
  });

  payClear.addEventListener("click", () => {
    payRecipientName.value = "";
    payRecipientRef.value = "";
    payAmount.value = "";
    payNote.value = "";
    STATE.selectedAmountCents = null;
    payError.hidden = true;
    amountPresets.forEach((btn) => btn.classList.remove("is-selected"));
    syncComposerForAccount();
    payRecipientName.focus();
  });

  // ------------------------------------------------------------------ submit payment
  paymentForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    payError.hidden = true;
    payError.textContent = "";

    const accountId = payAccount.value.trim();
    const recipientName = payRecipientName.value.trim();
    const recipientRef = payRecipientRef.value.trim();
    const amountCents = parseAmount(payAmount.value);
    const deviceId = getSelectedDeviceId();
    const note = payNote.value.trim();

    if (!accountId || !recipientName || recipientRef.length < 3 || !deviceId) {
      showFormError("Account, recipient name, recipient email/ID (3+ chars), and device are required.");
      return;
    }
    if (amountCents === null || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
      showFormError("Payment amount must be between $0.01 and $50,000.00.");
      return;
    }

    paySubmit.disabled = true;
    paySubmitLabel.textContent = "Scoring & sending…";

    try {
      const result = await apiJson("/transfers", {
        method: "POST",
        body: {
          account_id: accountId,
          recipient_name: recipientName,
          recipient_ref: recipientRef,
          amount_cents: amountCents,
          device_id: deviceId,
          note,
        },
      });

      const outcome = result.outcome || "allow";
      const score = Number(result.score) || 0;
      const band = result.band || "low";
      const factors = result.factors || [];

      const factorLine = factors.length
        ? factors.map((f) => esc(f.label) + " (+" + esc(f.points) + ")").join(" · ")
        : "No risk factors triggered.";

      let title = "Payment settled";
      let headline = money(amountCents) + " sent";
      let detail = "Sent to " + recipientName + " and settled immediately.";
      let footHtml =
        '<button class="btn btn-ghost" type="button" data-close-dialog="result-dialog">Close</button>' +
        '<button class="btn btn-primary" type="button" data-result-view="activity">View audit trail</button>';

      if (outcome === "review") {
        title = "Payment paused for review";
        headline = money(amountCents) + " paused";
        detail =
          "Case " +
          (result.case_reference || "") +
          " opened. The account stays open, but this payment waits for analyst verification.";
        footHtml =
          '<button class="btn btn-ghost" type="button" data-close-dialog="result-dialog">Close</button>' +
          '<button class="btn btn-primary" type="button" data-result-open-case="' +
          esc(result.case_id) +
          '">Open case ' +
          esc(result.case_reference || "") +
          "</button>";
      } else if (outcome === "lock") {
        title = "Account locked at database layer";
        headline = money(amountCents) + " blocked";
        detail =
          "Case " +
          (result.case_reference || "") +
          " opened and a SQLite hold now blocks all outgoing payments on this account until released.";
        footHtml =
          '<button class="btn btn-ghost" type="button" data-close-dialog="result-dialog">Close</button>' +
          '<button class="btn btn-primary" type="button" data-result-open-case="' +
          esc(result.case_id) +
          '">Inspect case ' +
          esc(result.case_reference || "") +
          "</button>";
      }

      const bodyHtml =
        '<div class="result-visual ' +
        bandClass(band) +
        '">' +
        '<div class="score-orb ' +
        bandClass(band) +
        " " +
        scoreClass(score) +
        '"><div class="score-orb-inner"><strong>' +
        score +
        "</strong><span>/100</span></div></div>" +
        "<div><h3>" +
        esc(headline) +
        "</h3><p>" +
        esc(detail) +
        "</p></div></div>" +
        '<div class="result-facts">' +
        '<div class="result-fact"><span>Score</span><strong>' +
        score +
        "/100 (" +
        esc(bandLabel(band)) +
        ")</strong></div>" +
        '<div class="result-fact"><span>Outcome</span><strong>' +
        esc(outcome === "allow" ? "Settled" : outcome === "review" ? "In review" : "On hold") +
        "</strong></div>" +
        "</div>" +
        '<p class="result-note"><strong>Factors:</strong> ' +
        factorLine +
        "</p>";

      openResultDialog("Payment result", title, bodyHtml, footHtml);

      toast(
        outcome === "allow"
          ? "Settled " + money(amountCents) + " to " + recipientName
          : outcome === "review"
            ? "Paused for review — case " + (result.case_reference || "")
            : "Account locked — case " + (result.case_reference || ""),
        { kind: outcome === "allow" ? "info" : "error" }
      );

      payRecipientName.value = "";
      payRecipientRef.value = "";
      payAmount.value = "";
      payNote.value = "";
      STATE.selectedAmountCents = null;
      amountPresets.forEach((btn) => btn.classList.remove("is-selected"));
      await loadDesk();
    } catch (err) {
      let msg = err.message || "Payment failed.";
      if (err.code === "account_on_hold") {
        msg = err.message + " The blocked attempt was recorded in the audit trail and on the blocking case.";
      }
      showFormError(msg);
      toast(msg, { kind: "error" });
      await loadDesk();
    } finally {
      paySubmit.disabled = false;
      paySubmitLabel.textContent = "Submit practice payment";
    }
  });

  function showFormError(message) {
    payError.textContent = message;
    payError.hidden = false;
  }

  // ------------------------------------------------------------------ desk view
  async function loadDesk() {
    try {
      const [overview, accountsData, casesData, transfersData] = await Promise.all([
        apiJson("/overview"),
        apiJson("/accounts"),
        apiJson("/cases?status=all"),
        apiJson("/transfers?limit=100"),
      ]);

      STATE.overview = overview;
      STATE.accounts = accountsData.accounts || [];
      STATE.allCases = casesData.cases || [];
      STATE.transfers = transfersData.transfers || [];

      const m = overview.metrics || {};
      updateNavBadge(m.open_cases);

      metricsGrid.innerHTML =
        '<div class="metric-card c-accent">' +
        '<div class="metric-top"><span class="metric-label">Open cases</span>' +
        '<div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 5h8M8 13h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg></div></div>' +
        '<div class="metric-value">' +
        esc(m.open_cases ?? 0) +
        '</div><div class="metric-sub">' +
        esc(money(m.paused_funds_cents || 0)) +
        " paused in review</div></div>" +
        '<div class="metric-card c-amber">' +
        '<div class="metric-top"><span class="metric-label">Active holds</span>' +
        '<div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 8.1 7 9 4-.9 7-4.5 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path></svg></div></div>' +
        '<div class="metric-value">' +
        esc(m.active_holds ?? 0) +
        '</div><div class="metric-sub">Enforced by SQLite triggers</div></div>' +
        '<div class="metric-card c-green">' +
        '<div class="metric-top"><span class="metric-label">Resolved cases</span>' +
        '<div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></div></div>' +
        '<div class="metric-value">' +
        esc(m.resolved_cases ?? 0) +
        '</div><div class="metric-sub">' +
        esc(money(m.settled_today_cents || 0)) +
        " settled today</div></div>" +
        '<div class="metric-card c-ink">' +
        '<div class="metric-top"><span class="metric-label">Demo accounts</span>' +
        '<div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg></div></div>' +
        '<div class="metric-value">' +
        esc(m.accounts_total ?? 0) +
        '</div><div class="metric-sub">Fictional seed profiles</div></div>';

      heroSummary.textContent =
        m.active_holds > 0
          ? m.active_holds +
            " account" +
            (m.active_holds === 1 ? "" : "s") +
            " on hold and " +
            m.open_cases +
            " open case" +
            (m.open_cases === 1 ? "" : "s") +
            " waiting for review."
          : m.open_cases > 0
            ? m.open_cases + " open case(s) waiting for review; no accounts are on hold."
            : "All clear. No open cases or active holds right now.";

      renderAttentionList(STATE.allCases.filter((c) => c.status === "open"));
      renderRecentCasesTable(STATE.allCases.slice(0, 6));
      populateAccountSelect();
    } catch (_err) {
      toast("Unable to load the review desk.", { kind: "error" });
    }
  }

  function renderAttentionList(openCases) {
    if (!openCases.length) {
      attentionList.innerHTML =
        '<div class="empty-state compact">' +
        '<div class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></div>' +
        "<strong>Nothing needs attention</strong>" +
        "<p>Every flagged payment has been resolved. Try a Quick scenario to open a new review or lock case.</p></div>";
      return;
    }

    attentionList.innerHTML = openCases
      .slice(0, 6)
      .map((c) => {
        const flags = (c.risk_factors || [])
          .map((f) => '<span class="flag-mini">' + esc(f.label) + " +" + esc(f.points) + "</span>")
          .join("");
        const holdTag = c.account.on_hold
          ? '<span class="status-pill on_hold">Account held</span>'
          : '<span class="status-pill open">Review only</span>';
        return (
          '<button class="attention-card" type="button" data-open-case="' +
          esc(c.id) +
          '">' +
          '<div class="score-ring ' +
          bandClass(c.risk_band) +
          " " +
          scoreClass(c.risk_score) +
          '"><span>' +
          esc(c.risk_score) +
          "</span></div>" +
          '<div class="attention-main">' +
          '<div class="attention-title"><strong>' +
          esc(c.account.owner_name) +
          '</strong><span class="attention-ref">' +
          esc(c.reference) +
          "</span>" +
          holdTag +
          "</div>" +
          '<div class="attention-payment"><strong>' +
          esc(money(c.transfer.amount_cents)) +
          "</strong> to " +
          esc(c.transfer.recipient_name) +
          "</div>" +
          '<div class="attention-flags">' +
          flags +
          "</div></div>" +
          '<div class="attention-side">' +
          '<div class="attention-amount">' +
          esc(money(c.transfer.amount_cents)) +
          "</div>" +
          '<span class="attention-arrow">Review <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></span>' +
          "</div></button>"
        );
      })
      .join("");
  }

  function renderRecentCasesTable(cases) {
    if (!cases.length) {
      recentCases.innerHTML =
        '<div class="empty-state compact"><strong>No cases yet</strong><p>Flagged payments will appear here with their score and status.</p></div>';
      return;
    }

    const rows = cases
      .map(
        (c) =>
          "<tr>" +
          '<td><button class="case-link" type="button" data-open-case="' +
          esc(c.id) +
          '">' +
          esc(c.reference) +
          "</button></td>" +
          '<td><span class="table-primary">' +
          esc(c.account.owner_name) +
          '</span><span class="table-secondary">' +
          esc(c.account.id) +
          "</span></td>" +
          '<td><span class="table-primary">' +
          esc(c.transfer.recipient_name) +
          '</span><span class="table-secondary">' +
          esc(c.transfer.note || c.transfer.recipient_ref) +
          "</span></td>" +
          '<td class="table-amount">' +
          esc(money(c.transfer.amount_cents)) +
          "</td>" +
          '<td><span class="table-score ' +
          esc(c.risk_band) +
          '">' +
          esc(c.risk_score) +
          "/100</span></td>" +
          '<td><span class="status-pill ' +
          safeStatusClass(c.status) +
          '">' +
          esc(statusLabel(c.status)) +
          "</span></td>" +
          '<td class="table-muted">' +
          esc(formatDateTime(c.updated_at)) +
          "</td></tr>"
      )
      .join("");

    recentCases.innerHTML =
      '<table class="data-table">' +
      "<thead><tr>" +
      "<th>Case</th><th>From account</th><th>Recipient</th><th>Amount</th><th>Risk</th><th>Status</th><th>Updated</th>" +
      "</tr></thead><tbody>" +
      rows +
      "</tbody></table>";
  }

  // ------------------------------------------------------------------ cases view
  async function loadCases(filter = STATE.caseFilter) {
    STATE.caseFilter = filter;
    try {
      const [filtered, overview] = await Promise.all([
        apiJson("/cases?status=" + encodeURIComponent(filter)),
        apiJson("/overview"),
      ]);
      STATE.cases = filtered.cases || [];
      updateNavBadge(overview.metrics ? overview.metrics.open_cases : 0);

      caseFilters.forEach((btn) => {
        const active = btn.dataset.filter === filter;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
        btn.setAttribute("tabindex", active ? "0" : "-1");
      });

      const filterText = filter === "all" ? "all statuses" : statusLabel(filter).toLowerCase();
      queueCount.textContent =
        STATE.cases.length + " case" + (STATE.cases.length === 1 ? "" : "s") + " · " + filterText;

      if (!STATE.cases.length) {
        caseList.innerHTML =
          '<div class="empty-state compact">' +
          '<div class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 12l2 2 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></div>' +
          "<strong>No matching cases</strong>" +
          "<p>No cases match the " +
          esc(filterText) +
          " filter right now.</p></div>";
        return;
      }

      caseList.innerHTML = STATE.cases
        .map((c) => {
          const flagsHtml = (c.risk_factors || [])
            .map((f) => '<span class="flag-mini">' + esc(f.label) + " +" + esc(f.points) + "</span>")
            .join("");
          return (
            '<button class="case-row" type="button" data-open-case="' +
            esc(c.id) +
            '">' +
            '<div class="score-ring ' +
            bandClass(c.risk_band) +
            " " +
            scoreClass(c.risk_score) +
            '"><span>' +
            esc(c.risk_score) +
            "</span></div>" +
            '<div class="case-row-main"><div class="case-row-ref"><strong>' +
            esc(c.reference) +
            '</strong><span class="status-pill ' +
            safeStatusClass(c.status) +
            '">' +
            esc(statusLabel(c.status)) +
            "</span></div>" +
            '<div class="case-row-owner">' +
            esc(c.account.owner_name) +
            "</div></div>" +
            '<div class="case-row-payment"><div class="case-row-recipient">' +
            esc(c.transfer.recipient_name) +
            '</div><div class="case-row-note">' +
            esc(c.transfer.note || c.transfer.recipient_ref) +
            "</div></div>" +
            '<div class="case-row-flags">' +
            flagsHtml +
            "</div>" +
            '<div class="case-row-amount"><strong>' +
            esc(money(c.transfer.amount_cents)) +
            "</strong><span>" +
            esc(formatDateTime(c.created_at)) +
            "</span></div>" +
            '<div class="case-row-status"><span class="band-badge ' +
            esc(c.risk_band) +
            '">' +
            esc(bandLabel(c.risk_band)) +
            "</span></div></button>"
          );
        })
        .join("");
    } catch (_err) {
      toast("Unable to load the case queue.", { kind: "error" });
    }
  }

  caseFilters.forEach((btn, idx) => {
    btn.addEventListener("click", () => loadCases(btn.dataset.filter));
    btn.addEventListener("keydown", (e) => {
      let nextIdx = null;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % caseFilters.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + caseFilters.length) % caseFilters.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = caseFilters.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        caseFilters[nextIdx].focus();
        loadCases(caseFilters[nextIdx].dataset.filter);
      }
    });
  });

  // ------------------------------------------------------------------ accounts view
  async function loadAccounts() {
    try {
      const data = await apiJson("/accounts");
      STATE.accounts = data.accounts || [];

      accountsGrid.innerHTML = STATE.accounts
        .map((acc) => {
          const initials = (acc.owner_name || "")
            .split(/\s+/)
            .filter(Boolean)
            .map((p) => p[0])
            .join("")
            .slice(0, 2)
            .toUpperCase() || "?";

          const holdHtml = acc.active_hold
            ? '<div class="hold-callout">' +
              '<div class="hold-callout-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 8.1 7 9 4-.9 7-4.5 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path></svg>Account hold active (blocks outgoing funds)</div>' +
              "<p>" +
              esc(acc.active_hold.reason) +
              "</p>" +
              '<div class="hold-callout-actions">' +
              '<button class="hold-link" type="button" data-release-hold="' +
              esc(acc.id) +
              '">Release hold</button>' +
              (acc.active_hold.case_id
                ? '<button class="hold-link" type="button" data-open-case="' +
                  esc(acc.active_hold.case_id) +
                  '">Open blocking case</button>'
                : "") +
              "</div></div>"
            : '<div class="hold-callout neutral">' +
              '<div class="hold-callout-title"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path d="m9 12 2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>No active hold</div>' +
              "<p>Outgoing payments are allowed to run through risk scoring.</p></div>";

          const devicesHtml = (acc.known_devices || [])
            .map(
              (d) =>
                '<span class="info-pill">' +
                esc(d.label) +
                " <code>" +
                esc(d.device_id) +
                "</code></span>"
            )
            .join("");

          const recipientsHtml = (acc.known_recipients || [])
            .map(
              (r) =>
                '<span class="info-pill">' +
                esc(r.display_name) +
                " <code>" +
                esc(r.recipient_ref) +
                "</code></span>"
            )
            .join("");

          return (
            '<article class="account-card' +
            (acc.on_hold ? " is-held" : "") +
            '">' +
            '<div class="account-head"><div class="account-identity"><div class="avatar" aria-hidden="true">' +
            esc(initials) +
            "</div><div><h2>" +
            esc(acc.owner_name) +
            "</h2><p>" +
            esc(acc.email) +
            '</p></div></div><span class="meta-chip ' +
            (acc.on_hold ? "on_hold" : "active") +
            '">' +
            esc(acc.on_hold ? "On hold" : "Active") +
            "</span></div>" +
            '<div class="account-balance-row"><div><span class="account-balance-label">Available balance</span>' +
            '<div class="account-balance">' +
            esc(money(acc.balance_cents)) +
            '</div></div><div class="account-meta"><span class="meta-chip">' +
            esc(acc.open_cases) +
            " open case" +
            (acc.open_cases === 1 ? "" : "s") +
            "</span>" +
            (acc.phone ? '<span class="meta-chip">' + esc(acc.phone) + "</span>" : "") +
            "</div></div>" +
            holdHtml +
            '<div class="account-section"><div class="account-section-title">Recognized devices</div><div class="pill-list">' +
            (devicesHtml || '<span class="info-pill">None recorded</span>') +
            "</div></div>" +
            '<div class="account-section"><div class="account-section-title">Saved recipients</div><div class="pill-list">' +
            (recipientsHtml || '<span class="info-pill">None saved</span>') +
            '</div></div><div class="account-foot"><span class="account-id">' +
            esc(acc.id) +
            '</span><button class="btn btn-secondary btn-small" type="button" data-account-detail="' +
            esc(acc.id) +
            '">Details</button></div></article>'
          );
        })
        .join("");
    } catch (_err) {
      toast("Unable to load accounts.", { kind: "error" });
    }
  }

  async function openAccountDetail(accountId) {
    try {
      const data = await apiJson("/accounts/" + encodeURIComponent(accountId));
      const acc = data.account;
      const band = acc.on_hold ? "high" : "low";
      const bodyHtml =
        '<div class="result-visual ' +
        bandClass(band) +
        '">' +
        '<div class="score-orb ' +
        bandClass(band) +
        " " +
        scoreClass(acc.on_hold ? 100 : 0) +
        '"><div class="score-orb-inner"><strong>' +
        esc(acc.on_hold ? "HELD" : "OK") +
        "</strong><span>status</span></div></div>" +
        "<div><h3>" +
        esc(money(acc.balance_cents)) +
        " available</h3><p>" +
        esc(acc.email) +
        " · " +
        esc(acc.phone) +
        "</p></div></div>" +
        '<div class="result-facts">' +
        '<div class="result-fact"><span>Account ID</span><strong>' +
        esc(acc.id) +
        "</strong></div>" +
        '<div class="result-fact"><span>Open cases</span><strong>' +
        esc(acc.open_cases) +
        "</strong></div>" +
        '<div class="result-fact"><span>Active holds</span><strong>' +
        esc((acc.active_holds || []).length) +
        "</strong></div>" +
        '<div class="result-fact"><span>Opened</span><strong>' +
        esc(formatDate(acc.opened_on)) +
        "</strong></div></div>" +
        '<p class="result-note">Recent transfers: ' +
        esc((acc.recent_transfers || []).length) +
        " · Ledger entries shown: " +
        esc((acc.recent_ledger || []).length) +
        ".</p>";

      const footHtml =
        '<button class="btn btn-ghost" type="button" data-close-dialog="result-dialog">Close</button>' +
        (acc.on_hold
          ? '<button class="btn btn-danger" type="button" data-result-release-hold="' +
            esc(acc.id) +
            '">Release hold</button>'
          : "");
      openResultDialog("Fictional account", acc.owner_name, bodyHtml, footHtml);
    } catch (err) {
      toast(err.message || "Unable to load account details.", { kind: "error" });
    }
  }

  // ------------------------------------------------------------------ case drawer
  async function openCaseDrawer(caseId) {
    if (!caseId) return;
    STATE.lastFocusedEl = document.activeElement;
    STATE.activeCaseId = caseId;
    drawerContent.innerHTML =
      '<div class="drawer-body"><div class="skeleton drawer-skeleton"></div></div>';
    drawerScrim.classList.add("is-open");
    drawerScrim.setAttribute("aria-hidden", "false");
    caseDrawer.classList.add("is-open");
    caseDrawer.setAttribute("aria-hidden", "false");
    document.body.classList.add("drawer-open");

    try {
      const data = await apiJson("/cases/" + encodeURIComponent(caseId));
      STATE.activeCaseData = data.case;
      renderCaseDrawer(data.case);
      const closeBtn = caseDrawer.querySelector("[data-close-dialog='case-drawer']");
      if (closeBtn) closeBtn.focus();
    } catch (err) {
      toast(err.message || "Unable to open case.", { kind: "error" });
      closeDrawer();
    }
  }

  function closeDrawer() {
    drawerScrim.classList.remove("is-open");
    drawerScrim.setAttribute("aria-hidden", "true");
    caseDrawer.classList.remove("is-open");
    caseDrawer.setAttribute("aria-hidden", "true");
    document.body.classList.remove("drawer-open");
    drawerContent.innerHTML = "";
    STATE.activeCaseId = null;
    STATE.activeCaseData = null;
    if (STATE.lastFocusedEl && typeof STATE.lastFocusedEl.focus === "function") {
      STATE.lastFocusedEl.focus();
      STATE.lastFocusedEl = null;
    }
  }

  drawerScrim.addEventListener("click", closeDrawer);

  function renderCaseDrawer(c) {
    const hold = c.hold;
    const holdHistory = c.hold_history || [];
    const blocked = c.blocked_attempts || [];
    const notes = c.notes || [];
    const timeline = c.timeline || [];
    const recent = c.recent_activity || [];

    const driversHtml = (c.risk_factors || []).length
      ? (c.risk_factors || [])
          .map(
            (f) =>
              '<div class="driver-row"><div class="driver-points">+' +
              esc(f.points) +
              "</div><div><strong>" +
              esc(f.label) +
              "</strong><span>" +
              esc(f.detail) +
              "</span></div></div>"
          )
          .join("")
      : '<div class="driver-row"><div class="driver-points">+0</div><div><strong>No risk factors</strong><span>This transfer triggered no scoring rules.</span></div></div>';

    const holdBlock = hold
      ? '<div class="drawer-hold">' +
        '<div class="drawer-hold-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 8.1 7 9 4-.9 7-4.5 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path></svg>Account hold active</div>' +
        "<p>" +
        esc(hold.reason) +
        "</p>" +
        '<div class="drawer-hold-meta"><span>Placed by ' +
        esc(hold.placed_by || "risk-engine") +
        " · " +
        esc(formatDateTime(hold.placed_at)) +
        "</span></div>" +
        '<div class="drawer-hold-actions">' +
        '<button class="btn btn-secondary btn-small" type="button" data-release-hold="' +
        esc(c.account.id) +
        '">Release hold separately</button>' +
        "</div></div>"
      : "";

    const holdHistoryHtml = holdHistory.length
      ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Hold history</h3><span class="drawer-section-count">' +
        holdHistory.length +
        '</span></div><div class="driver-list">' +
        holdHistory
          .map(
            (h) =>
              '<div class="driver-row hold-row"><span class="hold-state-pill ' +
              (h.released_at ? "is-released" : "is-active") +
              '">' +
              (h.released_at ? "Released" : "Active") +
              "</span><div><strong>" +
              esc(h.reason) +
              "</strong><span>Placed by " +
              esc(h.placed_by || "risk-engine") +
              " · " +
              esc(formatDateTime(h.placed_at)) +
              (h.released_at
                ? " · Released by " + esc(h.released_by || "Analyst") + " on " + esc(formatDateTime(h.released_at))
                : "") +
              "</span></div></div>"
          )
          .join("") +
        "</div></div>"
      : "";

    const blockedHtml = blocked.length
      ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Blocked by ledger hold</h3><span class="drawer-section-count">' +
        blocked.length +
        " attempt" +
        (blocked.length === 1 ? "" : "s") +
        '</span></div><div class="blocked-box">' +
        blocked
          .map(
            (b) =>
              '<div class="blocked-item"><div><strong>' +
              esc(b.recipient_name) +
              " · " +
              esc(money(b.amount_cents)) +
              "</strong><span>Device " +
              esc(b.device_id) +
              " · " +
              esc(formatDateTime(b.blocked_at)) +
              "</span></div><code>Blocked</code></div>"
          )
          .join("") +
        "</div></div>"
      : "";

    const recentHtml = recent.length
      ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Other account activity</h3><span class="drawer-section-count">' +
        recent.length +
        '</span></div><div class="driver-list">' +
        recent
          .map(
            (r) =>
              '<div class="driver-row"><div class="driver-points">' +
              esc(r.risk_score) +
              "</div><div><strong>" +
              esc(money(r.amount_cents)) +
              " to " +
              esc(r.recipient_name) +
              "</strong><span>" +
              esc(statusLabel(r.status)) +
              " · " +
              esc(formatDateTime(r.created_at)) +
              "</span></div></div>"
          )
          .join("") +
        "</div></div>"
      : "";

    const footActions =
      c.status === "open"
        ? '<button class="btn btn-success" type="button" data-resolve-action="approve">Approve &amp; settle</button>' +
          '<button class="btn btn-secondary" type="button" data-resolve-action="decline">Decline</button>' +
          '<button class="btn btn-danger" type="button" data-resolve-action="fraud">Confirm fraud</button>'
        : '<span class="closed-stamp"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>Resolved: ' +
          esc(statusLabel(c.status)) +
          "</span>";

    drawerContent.innerHTML =
      '<div class="drawer-head">' +
      '<div class="drawer-head-main">' +
      '<div class="drawer-head-top"><strong>' +
      esc(c.reference) +
      '</strong><span class="status-pill ' +
      safeStatusClass(c.status) +
      '">' +
      esc(statusLabel(c.status)) +
      "</span></div>" +
      '<h2 id="drawer-title">' +
      esc(c.transfer.recipient_name) +
      "</h2>" +
      '<div class="drawer-head-sub"><span>' +
      esc(c.account.owner_name) +
      "</span><span>·</span><code>" +
      esc(c.account.id) +
      "</code><span>·</span><span>" +
      esc(formatDateTime(c.created_at)) +
      "</span></div></div>" +
      '<div class="drawer-head-actions">' +
      '<button class="btn btn-secondary btn-small" type="button" id="drawer-export-btn"><span class="export-label">Export JSON</span></button>' +
      '<button class="icon-button" type="button" data-close-dialog="case-drawer" aria-label="Close case">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button>' +
      "</div></div>" +
      '<div class="drawer-body">' +
      '<div class="drawer-summary"><div><div class="summary-amount">' +
      esc(money(c.transfer.amount_cents)) +
      '</div><div class="summary-recipient">' +
      esc(c.transfer.recipient_name) +
      "<span>" +
      esc(c.transfer.recipient_ref) +
      "</span></div>" +
      '<div class="summary-sub"><span>Device <code>' +
      esc(c.transfer.device_id) +
      "</code></span><span>Status <code>" +
      esc(statusLabel(c.transfer.status)) +
      "</code></span>" +
      (c.transfer.note ? "<span>Note: " + esc(c.transfer.note) + "</span>" : "") +
      "</div></div>" +
      '<div class="score-orb ' +
      bandClass(c.risk_band) +
      " " +
      scoreClass(c.risk_score) +
      '"><div class="score-orb-inner"><strong>' +
      esc(c.risk_score) +
      "</strong><span>/100</span></div></div></div>" +
      holdBlock +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Risk drivers</h3><span class="drawer-section-count">' +
      (c.risk_factors || []).length +
      " factor" +
      ((c.risk_factors || []).length === 1 ? "" : "s") +
      '</span></div><div class="driver-list">' +
      driversHtml +
      "</div></div>" +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Investigation brief</h3></div><ul class="brief-list">' +
      (c.brief || []).map((line) => "<li>" + esc(line) + "</li>").join("") +
      "</ul></div>" +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Account facts</h3></div><div class="facts-grid">' +
      '<div class="fact-box"><span>Account holder</span><strong>' +
      esc(c.account.owner_name) +
      "</strong></div>" +
      '<div class="fact-box"><span>Available balance</span><strong>' +
      esc(money(c.account.balance_cents)) +
      "</strong></div>" +
      '<div class="fact-box"><span>Callback phone</span><strong>' +
      esc(c.account.phone) +
      "</strong></div>" +
      '<div class="fact-box"><span>Recipient status</span><strong>' +
      (c.recipient_known ? "Saved recipient" : "First-time recipient") +
      "</strong></div></div></div>" +
      (c.resolution
        ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Resolution</h3></div>' +
          '<div class="resolution-box ' +
          safeStatusClass(c.status) +
          '"><strong>' +
          esc(statusLabel(c.status)) +
          "</strong><p>" +
          esc(c.resolution) +
          "</p>" +
          (c.resolved_at ? "<time>" + esc(formatDateTime(c.resolved_at)) + "</time>" : "") +
          "</div></div>"
        : "") +
      holdHistoryHtml +
      blockedHtml +
      recentHtml +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Analyst notes</h3><span class="drawer-section-count">' +
      notes.length +
      '</span></div><div class="note-list">' +
      (notes.length
        ? notes
            .map(
              (n) =>
                '<div class="note-item"><p>' +
                esc(n.body) +
                '</p><div class="note-item-meta"><span>' +
                esc(n.author) +
                "</span><span>" +
                esc(formatDateTime(n.created_at)) +
                "</span></div></div>"
            )
            .join("")
        : '<p class="field-hint">No notes yet. Record callback details or verification steps below.</p>') +
      '</div><div class="note-form"><label class="sr-only" for="new-note-body">Add note</label>' +
      '<textarea id="new-note-body" rows="2" maxlength="1000" placeholder="Add a note to this case…"></textarea>' +
      '<div class="note-form-row"><input id="new-note-author" type="text" maxlength="80" value="Analyst" aria-label="Note author" placeholder="Your name">' +
      '<button class="btn btn-primary btn-small" id="add-note-btn" type="button">Add note</button></div>' +
      '<p class="form-error" id="note-error" role="alert" hidden></p></div></div>' +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Case timeline</h3><span class="drawer-section-count">' +
      timeline.length +
      '</span></div><div class="timeline">' +
      timeline
        .map(
          (ev) =>
            '<div class="timeline-item tone-' +
            toneForAction(ev.action) +
            '"><div class="timeline-dot"></div><div><div class="timeline-summary">' +
            esc(ev.summary) +
            '</div><div class="timeline-meta"><span>' +
            esc(ev.actor) +
            "</span><span>·</span><span>" +
            esc(formatDateTime(ev.at)) +
            "</span></div></div></div>"
        )
        .join("") +
      "</div></div></div>" +
      '<div class="drawer-foot">' +
      footActions +
      '<div class="foot-spacer"></div></div>';

    const exportBtn = drawerContent.querySelector("#drawer-export-btn");
    exportBtn.addEventListener("click", () => exportCase(c.id));

    const addNoteBtn = drawerContent.querySelector("#add-note-btn");
    const noteBody = drawerContent.querySelector("#new-note-body");
    const noteAuthor = drawerContent.querySelector("#new-note-author");
    const noteError = drawerContent.querySelector("#note-error");

    addNoteBtn.addEventListener("click", async () => {
      noteError.hidden = true;
      const body = noteBody.value.trim();
      const author = noteAuthor.value.trim() || "Analyst";
      if (!body) {
        noteError.textContent = "Write a note before saving.";
        noteError.hidden = false;
        return;
      }
      addNoteBtn.disabled = true;
      try {
        await apiJson("/cases/" + encodeURIComponent(c.id) + "/notes", {
          method: "POST",
          body: { author, body },
        });
        toast("Note added to " + c.reference + ".");
        await openCaseDrawer(c.id);
        await refreshCurrentViews();
      } catch (err) {
        noteError.textContent = err.message || "Unable to add note.";
        noteError.hidden = false;
      } finally {
        addNoteBtn.disabled = false;
      }
    });
  }

  // ------------------------------------------------------------------ action dialog
  function setActionSummary(primary, secondary, badge) {
    actionSummary.hidden = false;
    actionSummary.querySelector("strong").textContent = primary;
    actionSummary.querySelector("span").textContent = secondary;
    actionSummary.querySelector("code").textContent = badge;
  }

  function openResolveDialog(action, caseData) {
    STATE.actionContext = { kind: "resolve", action, caseId: caseData.id };
    actionModeInput.value = action;
    actionTargetInput.value = caseData.id;
    actionError.hidden = true;
    actionError.textContent = "";
    actionReviewer.value = "Analyst";
    actionNote.value = "";
    actionReviewerField.hidden = false;
    actionNoteField.hidden = false;
    actionConfirm.className = "btn btn-primary";

    if (action === "approve") {
      actionKicker.textContent = "Resolve case · Approve";
      actionTitle.textContent = "Approve and settle payment";
      actionDescription.textContent =
        "Settles this payment, clears the case, and releases any hold placed by this case. Holds from other fraud cases stay active.";
      actionNoteLabel.textContent = "Verification note";
      actionNoteHint.textContent = "Optional";
      actionConfirm.textContent = "Approve & settle";
      actionConfirm.className = "btn btn-success";
      setActionSummary(
        caseData.transfer.recipient_name,
        caseData.account.owner_name + " · Case " + caseData.reference,
        money(caseData.transfer.amount_cents)
      );
    } else if (action === "decline") {
      actionKicker.textContent = "Resolve case · Decline";
      actionTitle.textContent = "Decline payment";
      actionDescription.textContent =
        "Cancels this payment without debiting the account and releases any hold placed by this case.";
      actionNoteLabel.textContent = "Decline note";
      actionNoteHint.textContent = "Optional";
      actionConfirm.textContent = "Decline payment";
      setActionSummary(
        caseData.transfer.recipient_name,
        caseData.account.owner_name + " · Case " + caseData.reference,
        money(caseData.transfer.amount_cents)
      );
    } else {
      actionKicker.textContent = "Resolve case · Fraud";
      actionTitle.textContent = "Confirm fraud";
      actionDescription.textContent =
        "Cancels this payment and keeps (or places) a database-enforced hold on the account until an analyst releases it.";
      actionNoteLabel.textContent = "Fraud reason (required)";
      actionNoteHint.textContent = "At least 4 characters";
      actionConfirm.textContent = "Confirm fraud";
      actionConfirm.className = "btn btn-danger";
      setActionSummary(
        caseData.transfer.recipient_name,
        caseData.account.owner_name + " · Case " + caseData.reference,
        money(caseData.transfer.amount_cents)
      );
    }

    actionDialog.showModal();
  }

  function openReleaseHoldDialog(accountId) {
    const acc = STATE.accounts.find((a) => a.id === accountId);
    STATE.actionContext = { kind: "release_hold", accountId };
    actionModeInput.value = "release_hold";
    actionTargetInput.value = accountId;
    actionError.hidden = true;
    actionError.textContent = "";
    actionReviewer.value = "Analyst";
    actionNote.value = "";
    actionReviewerField.hidden = false;
    actionNoteField.hidden = false;
    actionKicker.textContent = "Account hold";
    actionTitle.textContent = "Release account hold";
    actionDescription.textContent =
      "Lifts the oldest active hold on this account. Once no active holds remain, SQLite triggers will allow new outgoing payments again.";
    actionNoteLabel.textContent = "Release note (required)";
    actionNoteHint.textContent = "At least 4 characters";
    actionConfirm.textContent = "Release hold";
    actionConfirm.className = "btn btn-danger";
    setActionSummary(
      acc ? acc.owner_name : accountId,
      acc ? acc.email : "Fictional account",
      acc && acc.active_holds ? acc.active_holds.length + " active" : "Hold"
    );
    actionDialog.showModal();
  }

  function openResetDemoDialog() {
    setSidebarOpen(false);
    STATE.actionContext = { kind: "reset_demo" };
    actionModeInput.value = "reset_demo";
    actionTargetInput.value = "";
    actionError.hidden = true;
    actionError.textContent = "";
    actionReviewerField.hidden = true;
    actionNoteField.hidden = true;
    actionSummary.hidden = true;
    actionKicker.textContent = "Demo database";
    actionTitle.textContent = "Reset to seed data?";
    actionDescription.textContent =
      "Replaces all current local demo transfers, notes, holds, and audit events with the three original fictional accounts (Maya Chen, Omar Haddad, Priya Nair).";
    actionConfirm.textContent = "Reset demo data";
    actionConfirm.className = "btn btn-danger";
    actionDialog.showModal();
  }

  actionForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ctx = STATE.actionContext;
    if (!ctx) return;

    actionError.hidden = true;
    actionError.textContent = "";

    const actor = actionReviewer.value.trim() || "Analyst";
    const note = actionNote.value.trim();

    if ((ctx.kind === "release_hold" || (ctx.kind === "resolve" && ctx.action === "fraud")) && note.length < 4) {
      actionError.textContent = "Please add a short note of at least 4 characters.";
      actionError.hidden = false;
      return;
    }

    actionConfirm.disabled = true;
    try {
      if (ctx.kind === "resolve") {
        const res = await apiJson("/cases/" + encodeURIComponent(ctx.caseId) + "/resolve", {
          method: "POST",
          body: { action: ctx.action, reviewer: actor, note },
        });
        actionDialog.close();
        toast("Case " + res.case.reference + " marked " + statusLabel(res.case.status).toLowerCase() + ".");
        await openCaseDrawer(ctx.caseId);
        await refreshCurrentViews();
      } else if (ctx.kind === "release_hold") {
        const res = await apiJson("/accounts/" + encodeURIComponent(ctx.accountId) + "/release-hold", {
          method: "POST",
          body: { actor, note },
        });
        actionDialog.close();
        toast(
          res.account.on_hold
            ? "One hold released; another active hold remains on " + res.account.owner_name + "."
            : "Hold released for " + res.account.owner_name + "."
        );
        if (STATE.activeCaseId) await openCaseDrawer(STATE.activeCaseId);
        await refreshCurrentViews();
      } else if (ctx.kind === "reset_demo") {
        const data = await apiJson("/demo/reset", { method: "POST" });
        actionDialog.close();
        closeDrawer();
        await refreshCurrentViews();
        toast("Demo reset to fictional seed state (" + data.overview.metrics.open_cases + " open cases).");
      }
    } catch (err) {
      actionError.textContent = err.message || "Action failed.";
      actionError.hidden = false;
    } finally {
      actionConfirm.disabled = false;
    }
  });

  // ------------------------------------------------------------------ result dialog
  function openResultDialog(kicker, title, bodyHtml, footHtml) {
    resultKicker.textContent = kicker;
    resultTitle.textContent = title;
    resultBody.innerHTML = bodyHtml;
    resultFoot.innerHTML = footHtml;
    if (!resultDialog.open) resultDialog.showModal();
  }

  // ------------------------------------------------------------------ audit trail
  async function loadAudit() {
    try {
      const data = await apiJson("/audit?limit=60");
      const events = data.events || [];
      if (!events.length) {
        auditList.innerHTML =
          '<div class="empty-state compact"><strong>No audit events yet</strong><p>Actions taken in the review desk appear here automatically.</p></div>';
        return;
      }

      auditList.innerHTML = events
        .map((ev) => {
          const detail = ev.detail || {};
          const extras = [];
          if (detail.hold_id) extras.push("<span>Hold " + esc(detail.hold_id) + "</span>");
          if (detail.amount_cents !== undefined) extras.push("<span>" + esc(money(detail.amount_cents)) + "</span>");
          const caseBtn = ev.case_id
            ? '<button class="audit-case-link" type="button" data-open-case="' +
              esc(ev.case_id) +
              '">' +
              esc(ev.case_reference || ev.case_id) +
              "</button>"
            : "";

          return (
            '<div class="audit-item">' +
            '<div class="audit-icon tone-' +
            toneForAction(ev.action) +
            '"><svg viewBox="0 0 24 24" aria-hidden="true">' +
            iconForAction(ev.action) +
            "</svg></div>" +
            '<div><div class="audit-summary">' +
            esc(ev.summary) +
            '</div><div class="audit-meta"><span class="audit-action">' +
            esc(ev.action) +
            '</span><span class="sep">·</span><span>' +
            esc(ev.actor) +
            "</span>" +
            (extras.length ? '<span class="sep">·</span>' + extras.join('<span class="sep">·</span>') : "") +
            '</div></div><div class="audit-right"><time>' +
            esc(formatDateTime(ev.at)) +
            "</time>" +
            caseBtn +
            "</div></div>"
          );
        })
        .join("");
    } catch (_err) {
      toast("Unable to load the audit trail.", { kind: "error" });
    }
  }

  refreshAudit.addEventListener("click", loadAudit);

  function toneForAction(action) {
    const map = {
      "transfer.settled": "green",
      "case.cleared": "green",
      "hold.released": "green",
      "case.opened": "amber",
      "hold.placed": "amber",
      "case.declined": "red",
      "case.fraud_confirmed": "red",
      "transfer.blocked": "red",
      "note.added": "blue",
    };
    return map[action] || "blue";
  }

  function iconForAction(action) {
    const map = {
      "transfer.settled": '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>',
      "case.cleared": '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>',
      "hold.released": '<path d="M12 3 5 6v6c0 4.5 3 8.1 7 9 4-.9 7-4.5 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path><path d="m9 12 2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
      "case.opened": '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "hold.placed": '<path d="M12 3 5 6v6c0 4.5 3 8.1 7 9 4-.9 7-4.5 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path>',
      "case.declined": '<path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "case.fraud_confirmed": '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path d="M12 8v5M12 16h.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "transfer.blocked": '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path d="m6 6 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "note.added": '<path d="M5 4h14a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-4 3V5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"></path>',
    };
    return map[action] || '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle>';
  }

  // ------------------------------------------------------------------ export
  async function exportCase(caseId) {
    try {
      const res = await fetch(API + "/cases/" + encodeURIComponent(caseId) + "/export");
      if (!res.ok) throw new Error("Export failed (" + res.status + ").");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="?([^"]+)"?/);
      a.download = match ? match[1] : "rampart-case.json";
      a.href = url;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast("Case JSON export downloaded.");
    } catch (err) {
      toast(err.message || "Unable to export case.", { kind: "error" });
    }
  }

  async function refreshCurrentViews() {
    if (STATE.view === "desk") await loadDesk();
    else if (STATE.view === "cases") await loadCases(STATE.caseFilter);
    else if (STATE.view === "accounts") await loadAccounts();
    else if (STATE.view === "activity") await loadAudit();
  }

  // ------------------------------------------------------------------ delegated clicks & keys
  document.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-close-dialog]");
    if (closeBtn) {
      const target = closeBtn.dataset.closeDialog;
      if (target === "action-dialog" && actionDialog.open) actionDialog.close();
      else if (target === "result-dialog" && resultDialog.open) resultDialog.close();
      else if (target === "case-drawer") closeDrawer();
      return;
    }

    const goBtn = e.target.closest("[data-go-view]");
    if (goBtn) {
      showView(goBtn.dataset.goView, { focusComposer: goBtn.dataset.focusComposer === "true" });
      return;
    }

    const openCaseBtn = e.target.closest("[data-open-case]");
    if (openCaseBtn) {
      openCaseDrawer(openCaseBtn.dataset.openCase);
      return;
    }

    const resultOpenCase = e.target.closest("[data-result-open-case]");
    if (resultOpenCase) {
      if (resultDialog.open) resultDialog.close();
      openCaseDrawer(resultOpenCase.dataset.resultOpenCase);
      return;
    }

    const resultView = e.target.closest("[data-result-view]");
    if (resultView) {
      if (resultDialog.open) resultDialog.close();
      showView(resultView.dataset.resultView);
      return;
    }

    const resultRelease = e.target.closest("[data-result-release-hold]");
    if (resultRelease) {
      if (resultDialog.open) resultDialog.close();
      openReleaseHoldDialog(resultRelease.dataset.resultReleaseHold);
      return;
    }

    const releaseBtn = e.target.closest("[data-release-hold]");
    if (releaseBtn) {
      openReleaseHoldDialog(releaseBtn.dataset.releaseHold);
      return;
    }

    const accountDetailBtn = e.target.closest("[data-account-detail]");
    if (accountDetailBtn) {
      openAccountDetail(accountDetailBtn.dataset.accountDetail);
      return;
    }

    const resolveBtn = e.target.closest("[data-resolve-action]");
    if (resolveBtn && STATE.activeCaseData) {
      openResolveDialog(resolveBtn.dataset.resolveAction, STATE.activeCaseData);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (actionDialog.open || resultDialog.open) return;
      if (caseDrawer.classList.contains("is-open")) {
        closeDrawer();
      } else if (document.body.classList.contains("sidebar-open")) {
        setSidebarOpen(false);
        menuButton.focus();
      }
    }
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 900 && document.body.classList.contains("sidebar-open")) {
      setSidebarOpen(false);
    }
  });

  sidebarReset.addEventListener("click", openResetDemoDialog);

  // ------------------------------------------------------------------ init
  showView("desk");
})();
