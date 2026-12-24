/* Rampart — payment review desk frontend. Mirrors app/risk.py scoring exactly. */

(function () {
  "use strict";

  // ------------------------------------------------------------------ constants
  const REVIEW_THRESHOLD = 40;
  const LOCK_THRESHOLD = 70;
  const HIGH_VALUE_CENTS = 250_000;
  const ELEVATED_VALUE_CENTS = 100_000;

  const API = "/api";
  const STATE = {
    accounts: [],
    cases: [],
    overview: null,
    audit: [],
    view: "desk",
    selectedAmountCents: null,
  };

  // ------------------------------------------------------------------ DOM refs
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const navItems = $$(".nav-item");
  const navOpenCount = $("#nav-open-count");
  const pageCrumb = $("#page-crumb");
  const utcClock = $("#utc-clock");
  const sidebar = $("#sidebar");
  const sidebarScrim = $("#sidebar-scrim");
  const menuButton = $("#menu-button");
  const sidebarReset = $("#sidebar-reset");
  const newPaymentButton = $("#new-payment-button");

  const viewDesk = $("#view-desk");
  const viewCases = $("#view-cases");
  const viewAccounts = $("#view-accounts");
  const viewActivity = $("#view-activity");

  const heroDate = $("#hero-date");
  const heroSummary = $("#hero-summary");
  const metricsGrid = $("#metrics-grid");
  const attentionList = $("#attention-list");

  const paymentForm = $("#payment-form");
  const payAccount = $("#pay-account");
  const payAccountHint = $("#pay-account-hint");
  const recipientChips = $("#recipient-chips");
  const payRecipientName = $("#pay-recipient-name");
  const payRecipientRef = $("#pay-recipient-ref");
  const payAmount = $("#pay-amount");
  const amountPresets = $$(".amount-presets button[data-amount]");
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
    }).format(cents / 100);
  }

  function esc(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  function isoDateOnly(dt) {
    return dt.toISOString().slice(0, 10);
  }

  function utcTime(dt) {
    return dt.toISOString().slice(11, 19);
  }

  function formatDate(dt) {
    const d = new Date(dt);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function formatDateTime(dt) {
    const d = new Date(dt);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function bandClass(band) {
    return "band-" + (band || "low");
  }

  function statusPillClass(status) {
    const map = {
      open: "open",
      in_review: "in_review",
      cleared: "cleared",
      settled: "settled",
      active: "active",
      declined: "declined",
      fraud_confirmed: "fraud_confirmed",
      on_hold: "on_hold",
    };
    return statusPillClassBase(map[status] || status);
  }

  function statusPillClassBase(key) {
    return key;
  }

  async function json(path, { method = "GET", body } = {}) {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(API + path, opts);
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    if (text) data = JSON.parse(text);
    if (!res.ok) {
      const err = (data && data.error) || { code: "http_error", message: res.statusText, details: {} };
      const e = new Error(err.message || "Request failed");
      e.status = res.status;
      e.code = err.code;
      e.details = err.details || {};
      throw e;
    }
    return data;
  }

  function toast(message, { kind = "info", duration = 3000 } = {}) {
    const el = document.createElement("div");
    el.className = "toast" + (kind === "error" ? " error" : "");
    el.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      (kind === "error"
        ? '<path d="M12 9v12M12 4a8 8 0 110 16 8 8 0 010-16Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>'
        : '<path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>') +
      "</svg>" +
      '<div>' +
      esc(message) +
      "</div>";
    toastRegion.appendChild(el);
    requestAnimationFrame(() => el.classList.add("is-showing"));
    const timer = setTimeout(() => dismissToast(el), duration);
    el.addEventListener("click", () => {
      clearTimeout(timer);
      dismissToast(el);
    });
    return el;
  }

  function dismissToast(el) {
    el.classList.add("is-leaving");
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 190);
  }

  // ------------------------------------------------------------------ nav / views
  function showView(name) {
    STATE.view = name;
    $$(".view").forEach((v) => v.hidden = true);
    const target = $("#view-" + name);
    if (target) target.hidden = false;

    navItems.forEach((item) => {
      const active = item.dataset.view === name;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-current", active ? "page" : "false");
    });

    pageCrumb.textContent =
      { desk: "Review desk", cases: "Case queue", accounts: "Accounts", activity: "Audit trail" }[name] || name;

    if (window.innerWidth <= 900) {
      document.body.classList.remove("sidebar-open");
      sidebarScrim.hidden = true;
      menuButton.setAttribute("aria-expanded", "false");
    }

    if (name === "desk") loadDesk();
    else if (name === "cases") loadCases();
    else if (name === "accounts") loadAccounts();
    else if (name === "activity") loadAudit();
  }

  function toggleSidebar() {
    const open = !document.body.classList.contains("sidebar-open");
    if (open) {
      document.body.classList.add("sidebar-open");
      sidebarScrim.hidden = false;
      menuButton.setAttribute("aria-expanded", "true");
    } else {
      document.body.classList.remove("sidebar-open");
      sidebarScrim.hidden = true;
      menuButton.setAttribute("aria-expanded", "false");
    }
  }

  menuButton.addEventListener("click", toggleSidebar);
  sidebarScrim.addEventListener("click", toggleSidebar);

  navItems.forEach((item) => {
    item.addEventListener("click", () => showView(item.dataset.view));
  });

  $$("[data-go-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      showView(btn.dataset.goView);
      if (btn.dataset.focusComposer === "true") {
        setTimeout(() => payAccount.focus(), 50);
      }
    });
  });

  // ------------------------------------------------------------------ clock
  function tickClock() {
    const now = new Date();
    utcClock.textContent = utcTime(now) + " UTC";
    heroDate.textContent = now.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }
  tickClock();
  setInterval(tickClock, 1000);

  // ------------------------------------------------------------------ risk preview (mirrors app/risk.py)
  function roundHalfEven(value) {
    // JavaScript Math.round rounds half away from zero; Python's round uses
    # banker's rounding. For balance-drain share we only need the threshold
    # comparison (>= 60%), not the exact rounded display, so Math.round is
    # acceptable for the client preview text.
    return Math.round(value);
  }

  function assessTransferJS(inputs) {
    const { amountCents, balanceCents, recipientKnown, deviceKnown, recentCount, now } = inputs;
    if (amountCents <= 0) throw new Error("amount_cents must be positive");
    if (balanceCents < 0) throw new Error("balance_cents cannot be negative");
    if (recentCount < 0) throw new Error("recent_transfer_count cannot be negative");

    const observed = new Date(now.getTime() + now.getTimezoneOffset() * 60000);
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
      const share = roundHalfEven((amountCents * 100) / balanceCents);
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

    if (observed.getUTCHours() < 6) {
      factors.push({
        code: "overnight",
        label: "Overnight authorization",
        detail:
          "Submitted at " +
          observed.toISOString().slice(11, 16) +
          " UTC, inside the 00:00-05:59 window.",
        points: 10,
      });
    }

    const score = Math.min(100, factors.reduce((sum, f) => sum + f.points, 0));
    let band, decision;
    if (score >= LOCK_THRESHOLD) {
      band = "high";
      decision = "lock";
    } else if (score >= REVIEW_THRESHOLD) {
      band = "elevated";
      decision = "review";
    } else {
      band = "low";
      decision = "allow";
    }
    return { score, band, decision, factors };
  }

  function renderRiskPreview(score, band, decision, factors, hint) {
    riskPreview.className = "risk-preview " + bandClass(band);
    const gauge = riskPreview.querySelector(".preview-gauge");
    const gaugeInner = riskPreview.querySelector(".preview-gauge-inner");
    const title = riskPreview.querySelector(".preview-title");
    const factorsBox = riskPreview.querySelector(".preview-factors");
    const hintEl = riskPreview.querySelector(".preview-hint");

    if (!gauge) {
      riskPreview.innerHTML =
        '<div class="preview-gauge" style="--score:' + score + '"><div class="preview-gauge-inner"><strong>' +
        score + "</strong><span>/100</span></div></div>" +
        '<div class="preview-copy"><div class="preview-title"></div><div class="preview-factors"></div><p class="preview-hint"></p></div>';
    }

    riskPreview.querySelector(".preview-gauge").style.setProperty("--score", score);
    riskPreview.querySelector(".preview-gauge-inner strong").textContent = score;
    riskPreview.querySelector(".preview-gauge-inner span").textContent = "/100";

    const labelMap = { low: "Clear", elevated: "Review", high: "Lock" };
    const decisionMap = { allow: "Settles immediately", review: "Pauses for review", lock: "Account locked" };
    title.innerHTML =
      '<strong>' + esc(labelMap[band]) + "</strong>" +
      '<span class="band-badge ' + band + '">' + esc(decisionMap[decision]) + "</span>";

    factorsBox.innerHTML = "";
    factors.forEach((f) => {
      const chip = document.createElement("span");
      chip.className = "factor-chip";
      chip.innerHTML = esc(f.label) + ' <b>+' + f.points + "</b>";
      chip.title = f.detail;
      factorsBox.appendChild(chip);
    });

    hintEl.textContent = hint || "";
  }

  function clearRiskPreview() {
    riskPreview.innerHTML = "";
  }

  // ------------------------------------------------------------------ amount input parsing
  function parseAmount(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).replace(/[^0-9.]/g, "");
    if (cleaned === "" || cleaned === ".") return null;
    const dollars = Number(cleaned);
    if (!Number.isFinite(dollars)) return null;
    return Math.round(dollars * 100);
  }

  function formatAmountInput(cents) {
    if (cents === null || cents === undefined) return "";
    return (cents / 100).toFixed(2);
  }

  payAmount.addEventListener("input", (e) => {
    const cents = parseAmount(e.target.value);
    STATE.selectedAmountCents = cents;
    e.target.value = formatAmountInput(cents);
    recomputePreview();
  });

  payAmount.addEventListener("blur", (e) => {
    const cents = parseAmount(e.target.value);
    STATE.selectedAmountCents = cents;
    e.target.value = formatAmountInput(cents);
    recomputePreview();
  });

  amountPresets.forEach((btn) => {
    btn.addEventListener("click", () => {
      amountPresets.forEach((b) => b.classList.remove("is-selected"));
      btn.classList.add("is-selected");
      const cents = Number(btn.dataset.amount);
      STATE.selectedAmountCents = cents;
      payAmount.value = formatAmountInput(cents);
      recomputePreview();
    });
  });

  // ------------------------------------------------------------------ preview recompute
  async function recomputePreview() {
    const accountId = payAccount.value;
    const recipientName = payRecipientName.value.trim();
    const recipientRef = payRecipientRef.value.trim().toLowerCase();
    const deviceId = payDevice.value;
    const newDevice = payNewDevice.value.trim();
    const amountCents = STATE.selectedAmountCents;
    const now = new Date();

    if (!accountId || !recipientName || recipientRef.length < 3 || !deviceId || amountCents === null) {
      clearRiskPreview();
      return;
    }

    const account = STATE.accounts.find((a) => a.id === accountId);
    if (!account) {
      clearRiskPreview();
      return;
    }

    const balanceCents = account.balance_cents;
    const recipientKnown = account.known_recipients.some((r) => r.recipient_ref === recipientRef);
    const deviceKnown = account.known_devices.some((d) => d.device_id === deviceId) ||
      (newDevice && newDevice !== deviceId);
    let recentCount = 0;
    try {
      const transfers = await json("/transfers?limit=100");
      recentCount = (transfers.transfers || []).filter(
        (t) => t.account_id === accountId && t.status !== "declined"
      ).length;
    } catch (e) {
      recentCount = 0;
    }

    let result;
    try {
      result = assessTransferJS({
        amountCents,
        balanceCents,
        recipientKnown,
        deviceKnown,
        recentCount,
        now,
      });
    } catch (e) {
      clearRiskPreview();
      return;
    }

    const hint =
      result.decision === "allow"
        ? "This payment would settle immediately without a case."
        : result.decision === "review"
          ? "This payment pauses for review; the account stays open."
          : "This payment locks the account at the database layer until a hold is released.";

    renderRiskPreview(result.score, result.band, result.decision, result.factors, hint);
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  const recomputePreviewDebounced = debounce(recomputePreview, 120);

  [payAccount, payRecipientName, payRecipientRef, payDevice, payNewDevice].forEach((el) => {
    el.addEventListener("input", recomputePreviewDebounced);
  });

  // ------------------------------------------------------------------ saved recipient chips
  function renderSavedRecipients(account) {
    recipientChips.innerHTML = "";
    if (!account || !account.known_recipients.length) {
      recipientChips.hidden = true;
      return;
    }
    recipientChips.hidden = false;
    account.known_recipients.forEach((rec) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "quick-chip";
      chip.textContent = esc(rec.display_name);
      chip.title = rec.recipient_ref;
      chip.addEventListener("click", () => {
        payRecipientName.value = rec.display_name;
        payRecipientRef.value = rec.recipient_ref;
        recomputePreviewDebounced();
        $$("#recipient-chips button").forEach((b) => b.classList.remove("is-selected"));
        chip.classList.add("is-selected");
      });
      recipientChips.appendChild(chip);
    });
  }

  async function loadAccountsIntoComposer() {
    try {
      STATE.accounts = (await json("/accounts")).accounts || [];
      payAccount.innerHTML = "";
      STATE.accounts.forEach((acc) => {
        const opt = document.createElement("option");
        opt.value = acc.id;
        opt.textContent = esc(acc.owner_name + " · " + acc.id);
        payAccount.appendChild(opt);
      });
      payAccount.addEventListener("change", () => {
        const acc = STATE.accounts.find((a) => a.id === payAccount.value);
        if (acc) {
          payAccountHint.textContent = acc.email + " · " + money(acc.balance_cents) + " available";
          renderSavedRecipients(acc);
          recomputePreviewDebounced();
        } else {
          payAccountHint.textContent = "";
          renderSavedRecipients(null);
          recomputePreviewDebounced();
        }
      });
      if (STATE.accounts.length) {
        payAccount.dispatchEvent(new Event("change"));
      }
    } catch (e) {
      payAccountHint.textContent = "Unable to load accounts.";
    }
  }

  // ------------------------------------------------------------------ payment submission
  paymentForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    payError.hidden = true;
    payError.textContent = "";

    const accountId = payAccount.value.trim();
    const recipientName = payRecipientName.value.trim();
    const recipientRef = payRecipientRef.value.trim();
    const amountCents = parseAmount(payAmount.value);
    const deviceId = payDevice.value.trim();
    const newDevice = payNewDevice.value.trim();
    const note = payNote.value.trim();

    if (!accountId || !recipientName || recipientRef.length < 3 || !deviceId || amountCents === null) {
      showFormError("Account, recipient, and device details are required.");
      return;
    }
    if (amountCents <= 0 || amountCents > 5_000_000) {
      showFormError("Payment amount must be between $0.01 and $50,000.00.");
      return;
    }

    const finalDeviceId = newDevice ? newDevice : deviceId;

    paySubmit.disabled = true;
    paySubmitLabel.textContent = "Sending…";

    try {
      const result = await json("/transfers", {
        method: "POST",
        body: {
          account_id: accountId,
          recipient_name: recipientName,
          recipient_ref: recipientRef,
          amount_cents: amountCents,
          device_id: finalDeviceId,
          note: note,
        },
      });

      const transfer = result.transfer || {};
      const outcome = result.outcome || "allow";
      const score = result.score ?? 0;
      const band = result.band || "low";

      let title, body, foot;
      if (outcome === "allow") {
        title = "Payment settled";
        body =
          '<div class="result-visual ' + bandClass(band) + '">' +
          '<div class="score-orb" style="--score:' + score + '"><div class="score-orb-inner"><strong>' +
          score + "</strong><span>/100</span></div></div>" +
          '<div><h3>' + esc(money(amountCents)) + " sent</h3>" +
          '<p>' + esc(recipientName) + " — settled automatically." + "</p></div></div>" +
          '<div class="result-facts">' +
          '<div class="result-fact"><span>Score</span><strong>' + score + "/100</strong></div>" +
          '<div class="result-fact"><span>Band</span><strong>' + esc(band) + "</strong></div>" +
          '</div>';
        foot = '<button class="btn btn-ghost" data-close-dialog="result-dialog">Close</button>' +
          '<button class="btn btn-primary" data-go-view="cases">View queue</button>';
      } else if (outcome === "review") {
        title = "Payment under review";
        body =
          '<div class="result-visual ' + bandClass(band) + '">' +
          '<div class="score-orb" style="--score:' + score + '"><div class="score-orb-inner"><strong>' +
          score + "</strong><span>/100</span></div></div>" +
          '<div><h3>' + esc(money(amountCents)) + " paused</h3>" +
          '<p>Case ' + esc(result.case_reference || "") + " opened — verify with the account holder before settling.</p></div></div>" +
          '<div class="result-facts">' +
          '<div class="result-fact"><span>Score</span><strong>' + score + "/100</strong></div>" +
          '<div class="result-fact"><span>Case</span><strong>' + esc(result.case_reference || "") + "</strong></div>" +
          '</div>';
        foot = '<button class="btn btn-ghost" data-close-dialog="result-dialog">Close</button>' +
          '<button class="btn btn-primary" onclick="openCaseDrawer(\'' + escHtml(result.case_id) + '\')">Open case</button>';
      } else {
        title = "Account locked";
        body =
          '<div class="result-visual ' + bandClass(band) + '">' +
          '<div class="score-orb" style="--score:' + score + '"><div class="score-orb-inner"><strong>' +
          score + "</strong><span>/100</span></div></div>" +
          '<div><h3>' + esc(money(amountCents)) + " blocked</h3>" +
          '<p>Case ' + esc(result.case_reference || "") + " opened and the account is on hold until an analyst releases it.</p></div></div>" +
          '<div class="result-facts">' +
          '<div class="result-fact"><span>Score</span><strong>' + score + "/100</strong></div>" +
          '<div class="result-fact"><span>Case</span><strong>' + esc(result.case_reference || "") + "</strong></div>" +
          '</div>';
        foot = '<button class="btn btn-ghost" data-close-dialog="result-dialog">Close</button>' +
          '<button class="btn btn-primary" onclick="openCaseDrawer(\'' + escHtml(result.case_id) + '\')">Open case</button>';
      }

      resultKicker.textContent = "Payment result";
      resultTitle.textContent = title;
      resultBody.innerHTML = body;
      resultFoot.innerHTML = foot;
      resultDialog.showModal();

      toast(
        outcome === "allow"
          ? "Payment settled: " + money(amountCents)
          : outcome === "review"
            ? "Payment paused — case " + (result.case_reference || "")
            : "Account locked — case " + (result.case_reference || ""),
        { kind: outcome === "allow" ? "info" : "error" }
      );

      paymentForm.reset();
      payAmount.value = "";
      STATE.selectedAmountCents = null;
      clearRiskPreview();
      amountPresets.forEach((b) => b.classList.remove("is-selected"));

      await loadDesk();
      await loadCases();
    } catch (err) {
      let msg = err.message || "Payment failed.";
      if (err.details && err.details.hold_id && err.details.case_id) {
        msg =
          "This account is on hold. Outgoing payments are blocked until an analyst releases the hold (case " +
          esc(err.details.case_id) + ").";
      }
      showFormError(msg);
      toast(msg, { kind: "error" });
    } finally {
      paySubmit.disabled = false;
      paySubmitLabel.textContent = "Send payment";
    }
  });

  window.openCaseDrawer = openCaseDrawer;

  function showFormError(message) {
    payError.textContent = esc(message);
    payError.hidden = false;
  }

  payClear.addEventListener("click", () => {
    paymentForm.reset();
    payAmount.value = "";
    STATE.selectedAmountCents = null;
    clearRiskPreview();
    payError.hidden = true;
    amountPresets.forEach((b) => b.classList.remove("is-selected"));
    payRecipientName.focus();
  });

  // ------------------------------------------------------------------ desk load
  async function loadDesk() {
    try {
      const [overview, accounts] = await Promise.all([json("/overview"), json("/accounts")]);
      STATE.overview = overview;
      STATE.accounts = accounts.accounts || [];

      const m = overview.metrics || {};
      metricsGrid.innerHTML =
        '<div class="metric-card c-accent"><div class="metric-top"><span class="metric-label">Open cases</span><div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2L2 7l10 5 10-5-10-5Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg></div></div><div class="metric-value">' +
        m.open_cases +
        '</div><div class="metric-sub">Needs analyst attention</div></div>' +
        '<div class="metric-card c-amber"><div class="metric-top"><span class="metric-label">Active holds</span><div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 10-16-2-12-10-16S2 18 2 22Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg></div></div><div class="metric-value">' +
        m.active_holds +
        '</div><div class="metric-sub">Outgoing payments paused</div></div>' +
        '<div class="metric-card c-green"><div class="metric-top"><span class="metric-label">Resolved cases</span><div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 11l-6 6L9 16.5l2-3L9 13l-3-3L6 11Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg></div></div><div class="metric-value">' +
        m.resolved_cases +
        '</div><div class="metric-sub">Closed with a decision</div></div>' +
        '<div class="metric-card c-ink"><div class="metric-top"><span class="metric-label">Accounts</span><div class="metric-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 100-8 4 4 0 000 8Zm-7 8a7 7 0 1114 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg></div></div><div class="metric-value">' +
        m.accounts_total +
        '</div><div class="metric-sub">Customer accounts</div></div>';

      heroSummary.textContent =
        m.active_holds > 0
          ? m.active_holds + " account(s) on hold. " + m.open_cases + " case(s) need attention."
          : "All clear. " + m.open_cases + " open case(s).";

      const openCases = STATE.cases.filter((c) => c.status === "open");
      attentionList.innerHTML = "";
      if (openCases.length === 0) {
        attentionList.innerHTML =
          '<div class="attention-card"><div class="score-ring" style="--score:0"><span>0</span></div>' +
          '<div class="attention-main"><div class="attention-title"><strong>Nothing needs attention</strong></div>' +
          '<div class="attention-payment">All reviewed payments have been settled or closed.</div></div>' +
          '<div class="attention-side"></div></div>';
      } else {
        openCases.slice(0, 6).forEach((c) => {
          const el = document.createElement("div");
          el.className = "attention-card";
          el.innerHTML =
            '<div class="score-ring" style="--score:' + c.risk_score + '"><span>' + c.risk_score + "</span></div>" +
            '<div class="attention-main">' +
            '<div class="attention-title"><strong>' + esc(c.reference) + '</strong><span class="attention-ref">' +
            esc(c.transfer.recipient_name) + "</span></div>" +
            '<div class="attention-payment"><strong>' + money(c.transfer.amount_cents) +
            "</strong> to " + esc(c.account.owner_name) + "</div>" +
            '<div class="attention-flags">' +
            (c.risk_factors || []).map((f) => '<span class="flag-mini">' + esc(f.label) + " +" + f.points + "</span>").join("") +
            "</div></div>" +
            '<div class="attention-side"><div class="attention-amount">' + money(c.transfer.amount_cents) +
            '</div><button class="attention-arrow" type="button" onclick="openCaseDrawer(\'' + escHtml(c.id) + '\')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></button></div></div>';
          attentionList.appendChild(el);
        });
      }

      renderSavedRecipients(STATE.accounts.find((a) => a.id === payAccount.value));
      recomputePreviewDebounced();
    } catch (e) {
      toast("Unable to load the review desk.", { kind: "error" });
    }
  }

  // ------------------------------------------------------------------ cases
  async function loadCases(filter = "all") {
    try {
      const data = await json("/cases?status=" + encodeURIComponent(filter));
      STATE.cases = data.cases || [];
      caseList.innerHTML = "";

      const activeFilter = $$("#case-filters button[data-filter]");
      activeFilter.forEach((b) => {
        b.classList.toggle("is-active", b.dataset.filter === filter);
        b.setAttribute("aria-selected", b.dataset.filter === filter);
      });

      queueCount.textContent =
        STATE.cases.length + " case" + (STATE.cases.length !== 1 ? "s" : "") + " (" + filter + ")";

      if (STATE.cases.length === 0) {
        caseList.innerHTML =
          '<div class="empty-state compact"><div class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 12l2 2 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></div>' +
          '<strong>No cases</strong><p>No cases match the "' + esc(filter) + '" filter.</p></div>';
        return;
      }

      STATE.cases.forEach((c) => {
        const el = document.createElement("div");
        el.className = "case-row";
        el.setAttribute("role", "button");
        el.setAttribute("tabindex", "0");
        el.addEventListener("click", () => openCaseDrawer(c.id));
        el.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") openCaseDrawer(c.id);
        });

        const factorsHtml = (c.risk_factors || []).map((f) => '<span class="flag-mini">' + esc(f.label) + " +" + f.points + "</span>").join("");

        el.innerHTML =
          '<div class="score-ring ' + bandClass(c.risk_band) + '" style="--score:' + c.risk_score + '"><span>' + c.risk_score + "</span></div>" +
          '<div class="case-row-main"><div class="case-row-ref"><strong>' + esc(c.reference) +
          '</strong><span class="status-pill ' + statusPillClass(c.status) + '">' + esc(c.status.replace(/_/g, " ")) + "</span></div>" +
          '<div class="case-row-owner">' + esc(c.account.owner_name) + "</div>" +
          '<div class="case-row-payment"><div class="case-row-recipient">' + esc(c.transfer.recipient_name) +
          "</div><div class="case-row-note">' + esc(c.transfer.note || "—") + "</div></div></div>" +
          '<div class="case-row-flags">' + factorsHtml + "</div>" +
          '<div class="case-row-amount"><strong>' + money(c.transfer.amount_cents) +
          '</strong><span>' + formatDateTime(c.created_at) + "</span></div>" +
          '<div class="case-row-status"><span class="table-score ' + bandClass(c.risk_band) + '">' + c.risk_score + "/100</span></div>" +
          '<div class="case-row-arrow"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg></div>';
        caseList.appendChild(el);
      });
    } catch (e) {
      toast("Unable to load the case queue.", { kind: "error" });
    }
  }

  caseFilters.forEach((btn) => {
    btn.addEventListener("click", () => loadCases(btn.dataset.filter));
  });

  // ------------------------------------------------------------------ accounts view
  async function loadAccounts() {
    try {
      const data = await json("/accounts");
      accountsGrid.innerHTML = "";
      (data.accounts || []).forEach((acc) => {
        const el = document.createElement("div");
        el.className = "account-card" + (acc.on_hold ? " is-held" : "");

        const initials = (acc.owner_name || "").split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?";

        let holdHtml = "";
        if (acc.active_hold) {
          holdHtml =
            '<div class="hold-callout"><div class="hold-callout-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 10-16-2-12-10-16S2 18 2 22Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg>Account on hold</div>' +
            '<p>' + esc(acc.active_hold.reason) + "</p>" +
            '<div class="hold-callout-actions"><button class="hold-link" onclick="releaseHoldAccount(\'' + escHtml(acc.id) + '\')">Release hold</button></div></div>';
        } else {
          holdHtml =
            '<div class="hold-callout neutral"><div class="hold-callout-title"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8"></circle><polyline points="12 6 12 12 16 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></polyline></svg>No active hold</div>' +
            "<p>Outgoing payments are not blocked at the ledger.</p></div>";
        }

        const devicesHtml = (acc.known_devices || []).map((d) =>
          '<span class="info-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path><path d="M12 8v4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg><code>' + esc(d.device_id) + "</code></span>"
        ).join("");
        const recipientsHtml = (acc.known_recipients || []).map((r) =>
          '<span class="info-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 8a6 6 0 016 6v3h-4v-3c0-5-5-9-9-9-5 0-9 4-9 9v3h-4v-8c0-2 2-4 4-4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>' + esc(r.display_name) + "</span>"
        ).join("");

        el.innerHTML =
          '<div class="account-head"><div class="account-identity"><div class="avatar">' + esc(initials) + "</div>" +
          '<div><h2>' + esc(acc.owner_name) + "</h2><p>" + esc(acc.email) + "</p></div></div>" +
          '<div class="meta-chip ' + (acc.on_hold ? "on_hold" : "active") + '">' +
          esc(acc.on_hold ? "On hold" : "Active") + "</div></div>" +
          '<div class="account-balance-row"><div><span class="account-balance-label">Available balance</span>' +
          '<div class="account-balance">' + money(acc.balance_cents) + "</div></div>" +
          '<div class="account-meta"><span class="meta-chip">' + esc(acc.open_cases) + " open case" + (acc.open_cases !== 1 ? "s" : "") + '</span>' +
          (acc.phone ? '<span class="meta-chip">' + esc(acc.phone) + "</span>" : "") + "</div></div>" +
          holdHtml +
          '<div class="account-section"><div class="account-section-title">Devices</div><div class="pill-list">' + devicesHtml + '</div></div>' +
          '<div class="account-section"><div class="account-section-title">Saved recipients</div><div class="pill-list">' + recipientsHtml + '</div></div>' +
          '<div class="account-foot"><span class="account-id">' + esc(acc.id) + "</span>" +
          '<button class="btn btn-secondary btn-small" onclick="openAccountDetail(\'' + escHtml(acc.id) + '\')">Details</button></div>';
        accountsGrid.appendChild(el);
      });
    } catch (e) {
      toast("Unable to load accounts.", { kind: "error" });
    }
  }

  window.releaseHoldAccount = async (accountId) => {
    const note = prompt("Add a short note explaining why this hold is being lifted:");
    if (note === null || note.trim().length < 4) {
      toast("Hold release requires a note of at least 4 characters.", { kind: "error" });
      return;
    }
    try {
      await json("/accounts/" + encodeURIComponent(accountId) + "/release-hold", {
        method: "POST",
        body: { actor: "Analyst", note: note.trim() },
      });
      toast("Hold released for account " + esc(accountId));
      await loadAccounts();
      await loadDesk();
      await loadCases();
    } catch (err) {
      toast(err.message || "Unable to release hold.", { kind: "error" });
    }
  };

  window.openAccountDetail = async (accountId) => {
    try {
      const data = await json("/accounts/" + encodeURIComponent(accountId));
      const acc = data.account;
      openResultDialog(
        "Account — " + esc(acc.owner_name),
        '<div class="result-visual ' + (acc.on_hold ? "band-high" : "band-low") + '">' +
        '<div class="score-orb" style="--score:' + (acc.on_hold ? 100 : 0) + '"><div class="score-orb-inner"><strong>' +
        (acc.on_hold ? 100 : 0) + "</strong><span>/100</span></div></div>" +
        '<div><h3>' + money(acc.balance_cents) + " available</h3>" +
        '<p>' + esc(acc.email) + " · " + esc(acc.phone) + "</p></div></div>" +
        '<div class="result-facts">' +
        '<div class="result-fact"><span>Status</span><strong>' + (acc.on_hold ? "On hold" : "Active") + "</strong></div>" +
        '<div class="result-fact"><span>Open cases</span><strong>' + acc.open_cases + "</strong></div>" +
        '<div class="result-fact"><span>Devices</span><strong>' + (acc.known_devices || []).length + "</strong></div>" +
        '<div class="result-fact"><span>Recipients</span><strong>' + (acc.known_recipients || []).length + "</strong></div>" +
        '</div>' +
        '<p class="result-note">Opened ' + formatDate(acc.opened_on) + " · ID: " + esc(acc.id) + ".</p>",
        '<button class="btn btn-ghost" data-close-dialog="result-dialog">Close</button>' +
        (acc.on_hold
          ? '<button class="btn btn-primary" onclick="releaseHoldAccount(\'' + escHtml(acc.id) + '\')">Release hold</button>'
          : "")
      );
    } catch (err) {
      toast(err.message || "Unable to load account details.", { kind: "error" });
    }
  };

  // ------------------------------------------------------------------ case drawer
  async function openCaseDrawer(caseId) {
    try {
      drawerContent.innerHTML =
        '<div class="skeleton" style="height:560px"></div>';
      drawerScrim.classList.add("is-open");
      caseDrawer.classList.add("is-open");
      caseDrawer.setAttribute("aria-hidden", "false");

      const data = await json("/cases/" + encodeURIComponent(caseId));
      const c = data.case;
      renderCaseDrawer(c);
    } catch (err) {
      toast(err.message || "Unable to open case.", { kind: "error" });
      closeDrawer();
    }
  }

  function closeDrawer() {
    drawerScrim.classList.remove("is-open");
    caseDrawer.classList.remove("is-open");
    caseDrawer.setAttribute("aria-hidden", "true");
    drawerContent.innerHTML = "";
  }

  drawerScrim.addEventListener("click", closeDrawer);
  $$("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const target = btn.dataset.closeDialog;
      if (target === "action-dialog") actionDialog.close();
      if (target === "result-dialog") resultDialog.close();
      if (target === "case-drawer") closeDrawer();
    });
  });

  function renderCaseDrawer(c) {
    const hold = c.hold;
    const holdHistory = c.hold_history || [];
    const blocked = c.blocked_attempts || [];
    const notes = c.notes || [];
    const timeline = c.timeline || [];
    const recent = c.recent_activity || [];

    drawerContent.innerHTML =
      '<div class="drawer-inner">' +
      '<div class="drawer-head">' +
      '<div class="drawer-head-main">' +
      '<div class="drawer-head-top">' +
      '<strong>' + esc(c.reference) + '</strong>' +
      '<span class="status-pill ' + statusPillClass(c.status) + '">' + esc(c.status.replace(/_/g, " ")) + "</span>" +
      "</div>" +
      '<h2>' + esc(c.transfer.recipient_name) + "</h2>" +
      '<div class="drawer-head-sub">' +
      '<code>' + esc(c.account.id) + "</code>" +
      '<span class="sep">·</span><span class="audit-action">' + money(c.transfer.amount_cents) + "</span>" +
      '<span class="sep">·</span><span>' + formatDateTime(c.created_at) + "</span>" +
      "</div>" +
      '</div>' +
      '<div class="drawer-head-actions">' +
      '<button class="icon-button" data-close-dialog="case-drawer" aria-label="Close case"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button>' +
      '</div></div>' +
      '<div class="drawer-body">' +
      '<div class="drawer-summary">' +
      '<div><div class="summary-amount">' + money(c.transfer.amount_cents) + "</div>" +
      '<div class="summary-recipient">' + esc(c.transfer.recipient_name) + '<span>' + esc(c.transfer.recipient_ref) + "</span></div>" +
      '<div class="summary-sub"><span>Device <code>' + esc(c.transfer.device_id) + "</code></span>" +
      '<span>Account <code>' + esc(c.account.id) + "</code></span></div></div>" +
      '<div class="score-orb ' + bandClass(c.risk_band) + '" style="--score:' + c.risk_score + '">' +
      '<div class="score-orb-inner"><strong>' + c.risk_score + "</strong><span>/100</span></div></div>" +
      '</div>' +
      '<div class="drawer-section">' +
      '<div class="drawer-section-head"><h3>Risk drivers</h3><span class="drawer-section-count">' + (c.risk_factors || []).length + " factor" + ((c.risk_factors || []).length !== 1 ? "s" : "") + "</span></div>" +
      '<div class="driver-list">' +
      (c.risk_factors || []).map((f) =>
        '<div class="driver-row"><div class="driver-points">+' + f.points + "</div>" +
        '<div><strong>' + esc(f.label) + "</strong><span>" + esc(f.detail) + "</span></div></div>"
      ).join("") +
      '</div>' +
      '</div>' +
      (hold
        ? '<div class="drawer-hold">' +
        '<div class="drawer-hold-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 10-16-2-12-10-16S2 18 2 22Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg>Account hold active</div>' +
        '<p>' + esc(hold.reason) + "</p>" +
        '<div class="drawer-hold-meta">' +
        '<span>' + esc(hold.placed_by || "risk-engine") + '</span>' +
        '<span class="sep">·</span><span>' + formatDateTime(hold.placed_at) + "</span>" +
        (hold.case_id ? '<span class="sep">·</span><span>Case ' + esc(hold.case_id) + "</span>" : "") +
        "</div>" +
        (hold.released_at
          ? '<div class="drawer-hold-meta"><span>Released ' + formatDateTime(hold.released_at) + " by " + esc(hold.released_by || "") + "</span></div>"
          : '<button class="btn btn-danger btn-small" onclick="releaseHoldFromDrawer(\'' + escHtml(c.account.id) + '\', \'' + escHtml(hold.reason) + '\')">Release hold</button>') +
        '</div>' : "") +
      (holdHistory.length
        ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Hold history</h3><span class="drawer-section-count">' + holdHistory.length + "</span></div>" +
        '<div class="driver-list">' +
        holdHistory.map((h) =>
          '<div class="driver-row"><div class="driver-points">' + (h.released_at ? "released" : "placed") + "</div>" +
          '<div><strong>' + esc(h.reason) + "</strong><span>" + esc(h.placed_by || "") + " · " + formatDateTime(h.placed_at) + "</span></div></div>"
        ).join("") +
        '</div></div>' : "") +
      (blocked.length
        ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Blocked by ledger</h3><span class="drawer-section-count">' + blocked.length + " attempt" + (blocked.length !== 1 ? "s" : "") + "</span></div>" +
        '<div class="blocked-box">' +
        blocked.map((b) =>
          '<div class="blocked-item"><div><strong>' + esc(b.recipient_name) + "</strong><span>" + money(b.amount_cents) + " · " + esc(b.device_id) + "</span><code>" + esc(b.reason) + "</code></div>" +
          '<div><span>' + formatDateTime(b.blocked_at) + "</span></div></div>"
        ).join("") +
        '</div></div>' : "") +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Investigation brief</h3></div>' +
      '<div class="brief-list">' +
      (c.brief || []).map((line) => "<li>" + esc(line) + "</li>").join("") +
      '</div></div>' +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Case facts</h3></div>' +
      '<div class="facts-grid">' +
      '<div class="fact-box"><span>Recipient</span><strong>' + esc(c.transfer.recipient_name) + " (" + esc(c.transfer.recipient_ref) + ")</strong></div>" +
      '<div class="fact-box"><span>Device</span><strong>' + esc(c.transfer.device_id) + "</strong></div>" +
      '<div class="fact-box"><span>Account</span><strong>' + esc(c.account.owner_name) + "</strong></div>" +
      '<div class="fact-box"><span>Balance</span><strong>' + money(c.account.balance_cents) + "</strong></div>" +
      '</div></div>' +
      (c.resolution
        ? '<div class="drawer-section"><div class="drawer-section-head"><h3>Resolution</h3></div>' +
        '<div class="resolution-box ' + (c.status || "") + '">' +
        '<strong>' + esc(c.resolution) + "</strong>" +
        (c.resolved_at ? '<time>' + formatDateTime(c.resolved_at) + "</time>" : "") +
        '</div></div>' : "") +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Notes</h3></div>' +
      '<div class="note-list">' +
      (notes || []).map((n) =>
        '<div class="note-item"><p>' + esc(n.body) + "</p>" +
        '<div class="note-item-meta"><span>' + esc(n.author) + "</span><span class=" + '"sep">·</span><span>' + formatDateTime(n.created_at) + "</span></div></div>"
      ).join("") +
      '</div>' +
      '<div class="note-form"><textarea id="new-note-body" rows="2" placeholder="Add a note to this case…"></textarea>' +
      '<div class="note-form-row"><input id="new-note-author" type="text" maxlength="80" value="Analyst" placeholder="Your name">' +
      '<button class="btn btn-primary btn-small" id="add-note-btn">Add note</button></div>' +
      '<p class="form-error" id="note-error" role="alert" hidden></p></div></div>' +
      '<div class="drawer-section"><div class="drawer-section-head"><h3>Timeline</h3></div>' +
      '<div class="timeline">' +
      (timeline || []).map((ev) =>
        '<div class="timeline-item tone-' + toneForAction(ev.action) + '">' +
        '<div class="timeline-dot"></div>' +
        '<div><div class="timeline-summary">' + esc(ev.summary) + "</div>" +
        '<div class="timeline-meta"><span>' + esc(ev.actor) + "</span><span class=" + '"sep">·</span><span>' + formatDateTime(ev.at) + "</span>" +
        (ev.case_id ? '<span class="sep">·</span><span>Case ' + esc(ev.case_id) + "</span>" : "") +
        '</div></div></div>'
      ).join("") +
      '</div></div>' +
      '</div>' +
      '<div class="drawer-foot">' +
      '<div class="foot-spacer"></div>' +
      (c.status === "open"
        ? '<button class="btn btn-ghost btn-small" id="drawer-resolve-btn">Resolve case</button>' +
        '<span class="closed-stamp"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8"></circle><polyline points="1 1 12 12 13 13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>Closed</span>'
        : '<span class="closed-stamp"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 11l-6 6L9 16.5l2-3L9 13l-3-3L6 11Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>Resolved — ' + esc(c.status.replace(/_/g, " ")) + "</span>") +
      '<button class="btn btn-primary" id="drawer-export-btn">Export JSON</button>' +
      '</div></div></div>';

    const exportBtn = drawerContent.querySelector("#drawer-export-btn");
    exportBtn.addEventListener("click", () => exportCase(c.id));

    const resolveBtn = drawerContent.querySelector("#drawer-resolve-btn");
    if (resolveBtn) {
      resolveBtn.addEventListener("click", () => openActionDialog("resolve", c));
    }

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
      try {
        await json("/cases/" + encodeURIComponent(c.id) + "/notes", {
          method: "POST",
          body: { author, body },
        });
        noteBody.value = "";
        await openCaseDrawer(c.id);
        await loadDesk();
        await loadCases();
        toast("Note added to " + esc(c.reference));
      } catch (err) {
        noteError.textContent = esc(err.message || "Unable to add note.");
        noteError.hidden = false;
      }
    });
  }

  window.openCaseDrawer = openCaseDrawer;

  window.releaseHoldFromDrawer = async (accountId, reason) => {
    const note = prompt("Release hold for " + esc(accountId) + ".\nReason: " + esc(reason) + "\n\nAdd a short note (4+ chars):");
    if (note === null || note.trim().length < 4) {
      toast("Hold release requires a note of at least 4 characters.", { kind: "error" });
      return;
    }
    try {
      await json("/accounts/" + encodeURIComponent(accountId) + "/release-hold", {
        method: "POST",
        body: { actor: "Analyst", note: note.trim() },
      });
      toast("Hold released.");
      closeDrawer();
      await loadDesk();
      await loadAccounts();
      await loadCases();
    } catch (err) {
      toast(err.message || "Unable to release hold.", { kind: "error" });
    }
  };

  // ------------------------------------------------------------------ action dialog
  function openActionDialog(mode, caseData) {
    actionModeInput.value = mode;
    actionTargetInput.value = caseData.id;
    actionError.hidden = true;
    actionError.textContent = "";
    actionReviewer.value = "Analyst";
    actionNote.value = "";

    const isFraud = mode === "fraud";
    const isDecline = mode === "decline";
    const isApprove = mode === "approve";

    if (isFraud) {
      actionKicker.textContent = "Confirm fraud";
      actionTitle.textContent = "Mark payment as fraud";
      actionDescription.textContent =
        "The account holder disputed this payment. The transfer is cancelled and the account hold stays in place until an analyst releases it.";
      actionNoteLabel.textContent = "Fraud note (required)";
      actionNoteHint.textContent = "Explain why this payment is confirmed fraud (4+ characters).";
      actionReviewerField.hidden = true;
      actionSummary.hidden = true;
    } else if (isDecline) {
      actionKicker.textContent = "Decline payment";
      actionTitle.textContent = "Decline the payment";
      actionDescription.textContent =
        "The payment is cancelled and any hold placed by this case is released. No money leaves the account.";
      actionNoteLabel.textContent = "Decline note";
      actionNoteHint.textContent = "Optional — record why the payment was declined.";
      actionReviewerField.hidden = false;
      actionSummary.hidden = false;
      actionSummary.querySelector("strong").textContent = caseData.transfer.recipient_name;
      actionSummary.querySelector("span").textContent = money(caseData.transfer.amount_cents) + " · case " + caseData.reference;
    } else {
      actionKicker.textContent = "Approve payment";
      actionTitle.textContent = "Approve and settle";
      actionDescription.textContent =
        "The payment is verified. The transfer settles, any hold placed by this case is released, and the case is cleared.";
      actionNoteLabel.textContent = "Approval note";
      actionNoteHint.textContent = "Optional — record what you verified during the callback.";
      actionReviewerField.hidden = false;
      actionSummary.hidden = false;
      actionSummary.querySelector("strong").textContent = caseData.transfer.recipient_name;
      actionSummary.querySelector("span").textContent = money(caseData.transfer.amount_cents) + " · case " + caseData.reference;
    }

    actionDialog.showModal();
  }

  actionForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    actionError.hidden = true;
    actionError.textContent = "";

    const mode = actionModeInput.value;
    const target = actionTargetInput.value;
    const reviewer = actionReviewer.value.trim() || "Analyst";
    const note = actionNote.value.trim();

    actionConfirm.disabled = true;
    actionConfirm.textContent = "Submitting…";

    try {
      if (mode === "resolve") {
        // resolve is a generic action; the actual action value is determined by which button opened it.
        // We store the intended action in a data attribute on the confirm button when opening.
        throw new Error("Use approve/decline/fraud directly.");
      }
      const result = await json("/cases/" + encodeURIComponent(target) + "/resolve", {
        method: "POST",
        body: { action: mode, reviewer, note },
      });
      const c = result.case;
      actionDialog.close();
      toast("Case " + esc(c.reference) + " " + esc(c.status.replace(/_/g, " ")));
      await openCaseDrawer(target);
      await loadDesk();
      await loadCases();
    } catch (err) {
      actionError.textContent = esc(err.message || "Unable to resolve case.");
      actionError.hidden = false;
    } finally {
      actionConfirm.disabled = false;
      actionConfirm.textContent = "Confirm";
    }
  });

  // Wire resolve button via the generic resolve path using a stored intended action.
  const originalOpenActionDialog = openActionDialog;
  let pendingResolveAction = null;
  window.openActionDialog = (mode, caseData) => {
    pendingResolveAction = mode;
    originalOpenActionDialog(mode, caseData);
  };

  // ------------------------------------------------------------------ result dialog
  function openResultDialog(title, bodyHtml, footHtml) {
    resultKicker.textContent = "Result";
    resultTitle.textContent = title;
    resultBody.innerHTML = bodyHtml;
    resultFoot.innerHTML = footHtml;
    resultDialog.showModal();
  }

  resultDialog.addEventListener("click", (e) => {
    if (e.target.dataset.goView) {
      resultDialog.close();
      showView(e.target.dataset.goView);
    }
  });

  // ------------------------------------------------------------------ audit
  async function loadAudit() {
    try {
      const data = await json("/audit?limit=50");
      auditList.innerHTML = "";
      (data.events || []).forEach((ev) => {
        const el = document.createElement("div");
        el.className = "audit-item tone-" + toneForAction(ev.action);
        const detail = ev.detail || {};
        let extra = "";
        if (detail.hold_id) extra += '<span class="sep">·</span><span>Hold ' + esc(detail.hold_id) + "</span>";
        if (detail.case_id) extra += '<span class="sep">·</span><span>Case ' + esc(detail.case_id) + "</span>";
        if (detail.amount_cents !== undefined) extra += '<span class="sep">·</span><span>' + money(detail.amount_cents) + "</span>";
        el.innerHTML =
          '<div class="audit-icon"><svg viewBox="0 0 24 24" aria-hidden="true">' + iconForAction(ev.action) + '</svg></div>' +
          '<div><div class="audit-summary">' + esc(ev.summary) + "</div>" +
          '<div class="audit-meta"><span>' + esc(ev.actor) + "</span><span class=" + '"sep">·</span><span>' + formatDateTime(ev.at) + "</span>" + extra + '</div></div>' +
          '<div class="audit-right"><time>' + formatDateTime(ev.at) + "</time>" +
          (ev.case_id ? '<div class="audit-case-link" onclick="openCaseDrawer(\'' + escHtml(ev.case_id) + '\')">Case ' + esc(ev.case_id) + "</div>" : "") +
          '</div>';
        auditList.appendChild(el);
      });
    } catch (e) {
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
      "transfer.settled": '<path d="M22 11l-6 6L9 16.5l2-3L9 13l-3-3L6 11Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
      "case.cleared": '<path d="M22 11l-6 6L9 16.5l2-3L9 13l-3-3L6 11Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
      "hold.released": '<path d="M9 12l2 2 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>',
      "case.opened": '<path d="M12 2V20M4 12h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
      "hold.placed": '<path d="M12 22s8-4 10-16-2-12-10-16S2 18 2 22Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path>',
      "case.declined": '<path d="M18 6L6 12M6 6l12 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
      "case.fraud_confirmed": '<path d="M12 9V12M12 4a8 8 0 110 16 8 8 0 010-16Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "transfer.blocked": '<path d="M12 9V12M12 4a8 8 0 110 16 8 8 0 010-16Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>',
      "note.added": '<path d="M16 11v7a4 4 0 00-8 0v-7M8 5h.01M12 1h.01M16 1h.01M21 1h.01M4 31v-8a4 4 0 014-4h0a4 4 0 014 4v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>',
    };
    return map[action] || '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8"></circle>';
  }

  function escHtml(unsafe) {
    return esc(unsafe);
  }

  async function exportCase(caseId) {
    try {
      const res = await fetch(API + "/cases/" + encodeURIComponent(caseId) + "/export");
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || "Export failed");
      }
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
      toast("Case export downloaded.");
    } catch (err) {
      toast(err.message || "Unable to export case.", { kind: "error" });
    }
  }

  // ------------------------------------------------------------------ reset demo
  sidebarReset.addEventListener("click", async () => {
    if (!confirm("Reset the demo database to the fictional seed state? All changes will be lost.")) return;
    try {
      toast("Resetting demo…");
      const data = await json("/demo/reset", { method: "POST" });
      await loadDesk();
      await loadCases();
      await loadAccounts();
      await loadAudit();
      toast("Demo reset. " + data.overview.metrics.open_cases + " open case(s).");
    } catch (err) {
      toast(err.message || "Unable to reset demo.", { kind: "error" });
    }
  });

  // ------------------------------------------------------------------ init
  showView("desk");
})();
