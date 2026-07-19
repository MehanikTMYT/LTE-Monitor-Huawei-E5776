"use strict";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const ui = {
  liveBadge: $("#liveBadge"),
  liveBadgeText: $("#liveBadgeText"),
  pauseButton: $("#pauseButton"),
  pauseIcon: $("#pauseIcon"),
  pauseText: $("#pauseText"),
  refreshButton: $("#refreshButton"),
  layoutButton: $("#layoutButton"),
  layoutEditorBar: $("#layoutEditorBar"),
  resetLayoutButton: $("#resetLayoutButton"),
  finishLayoutButton: $("#finishLayoutButton"),
  dashboardLayout: $("#dashboardLayout"),
  exitButton: $("#exitButton"),
  errorBanner: $("#errorBanner"),
  errorTitle: $("#errorTitle"),
  errorText: $("#errorText"),
  signalValue: $("#signalValue"),
  signalPercent: $("#signalPercent"),
  signalBars: $("#signalBars"),
  networkPill: $("#networkPill"),
  connectionState: $("#connectionState"),
  downloadValue: $("#downloadValue"),
  uploadValue: $("#uploadValue"),
  downloadTotal: $("#downloadTotal"),
  uploadTotal: $("#uploadTotal"),
  sessionValue: $("#sessionValue"),
  roamingPill: $("#roamingPill"),
  wifiUsers: $("#wifiUsers"),
  sessionHealth: $("#sessionHealth"),
  batteryCard: $("#batteryCard"),
  batteryStatusPill: $("#batteryStatusPill"),
  batteryPercentValue: $("#batteryPercentValue"),
  batteryGauge: $("#batteryGauge"),
  batteryFill: $("#batteryFill"),
  batteryLevelText: $("#batteryLevelText"),
  batteryHint: $("#batteryHint"),
  assessmentCard: $("#assessmentCard"),
  assessmentTitle: $("#assessmentTitle"),
  assessmentNotes: $("#assessmentNotes"),
  latencySummary: $("#latencySummary"),
  localLatency: $("#localLatency"),
  externalLatency: $("#externalLatency"),
  targetGrid: $("#targetGrid"),
  historyBody: $("#historyBody"),
  sampleCount: $("#sampleCount"),
  lastUpdated: $("#lastUpdated"),
  speedChart: $("#speedChart"),
  latencyChart: $("#latencyChart"),
  speedChartEmpty: $("#speedChartEmpty"),
  latencyChartEmpty: $("#latencyChartEmpty"),
  speedTooltip: $("#speedTooltip"),
  latencyTooltip: $("#latencyTooltip"),
  settingsDialog: $("#settingsDialog"),
  settingsButton: $("#settingsButton"),
  closeSettings: $("#closeSettings"),
  cancelSettings: $("#cancelSettings"),
  settingsForm: $("#settingsForm"),
  settingsError: $("#settingsError"),
  routerUrlInput: $("#routerUrlInput"),
  intervalInput: $("#intervalInput"),
  timeoutInput: $("#timeoutInput"),
  historyLimitInput: $("#historyLimitInput"),
};

const state = {
  settings: {
    router_url: "http://192.168.1.1",
    interval_ms: 2500,
    ping_timeout_ms: 1100,
    history_limit: 360,
  },
  samples: [],
  paused: false,
  busy: false,
  layoutEditing: false,
  targetLayout: {
    order: [],
    groups: [],
  },
  widgetLayout: {
    groups: [],
  },
  timer: null,
};

const LAYOUT_STORAGE_KEY = "lte-monitor-dashboard-layout-v1";
const TARGET_LAYOUT_STORAGE_KEY = "lte-monitor-target-layout-v1";
const WIDGET_GROUP_STORAGE_KEY = "lte-monitor-widget-groups-v1";
const DEFAULT_WIDGET_GROUP_NAME = "Группа панелей";
const MASONRY_ROW_HEIGHT = 8;
let defaultLayoutOrder = [];
let storedLayoutOrder = [];
let masonryFrame = null;
let masonryObserver = null;
let activeTargetDrag = null;
let activeWidgetDrag = null;
let currentWidgetDropIntent = null;
let latestTargets = new Map();

const numberFormatter = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 2,
});

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatNumber(value, fallback = "—") {
  const number = Number(value);
  return Number.isFinite(number) ? numberFormatter.format(number) : fallback;
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 ** 2) return `${formatNumber(bytes / 1024)} КБ`;
  if (bytes < 1024 ** 3) return `${formatNumber(bytes / 1024 ** 2)} МБ`;
  return `${formatNumber(bytes / 1024 ** 3)} ГБ`;
}

function formatDuration(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  return [hours, minutes, secs].map((part) => String(part).padStart(2, "0")).join(":");
}

function formatClock(timestamp) {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function latencyOf(target, kind) {
  const check = target?.[kind];
  return check?.ok && Number.isFinite(Number(check.ms)) ? Number(check.ms) : null;
}

function targetById(sample, id) {
  return sample?.targets?.find((target) => target.id === id) ?? null;
}

function externalAverage(sample) {
  const values = (sample?.targets ?? [])
    .filter((target) => target.id !== "router")
    .map((target) => latencyOf(target, "tcp") ?? latencyOf(target, "icmp"))
    .filter((value) => value !== null);
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function checkText(check) {
  if (!check) return { text: "—", className: "loss" };
  if (check.ok) {
    return {
      text: check.ms === null || check.ms === undefined ? "OK" : `${check.ms} мс`,
      className: "",
    };
  }
  const names = {
    timeout: "TIMEOUT",
    loss: "LOSS",
    unavailable: "Н/Д",
    error: "ERR",
  };
  return { text: names[check.status] ?? "LOSS", className: "loss" };
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.headers ?? {}),
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function setLiveState(kind, text) {
  ui.liveBadge.className = `live-badge ${kind}`.trim();
  ui.liveBadgeText.textContent = text;
}

function updateSignal(sample) {
  const icon = Number(sample.signal_icon);
  const strength = Number(sample.signal_strength);
  const validIcon = Number.isFinite(icon) ? Math.max(0, Math.min(5, icon)) : 0;

  ui.signalValue.textContent = Number.isFinite(icon) ? `${icon}/5` : "—";
  ui.signalPercent.textContent = Number.isFinite(strength)
    ? `Условный уровень: ${strength}%`
    : "Точный RSRP недоступен";
  ui.networkPill.textContent = sample.network || "—";
  ui.connectionState.textContent = sample.connection || "—";

  [...ui.signalBars.children].forEach((bar, index) => {
    bar.classList.toggle("active", index < validIcon);
  });
}

function updateMetrics(sample) {
  ui.downloadValue.textContent = formatNumber(sample.download_mbps);
  ui.uploadValue.textContent = formatNumber(sample.upload_mbps);
  ui.downloadTotal.textContent = formatBytes(sample.download_bytes);
  ui.uploadTotal.textContent = formatBytes(sample.upload_bytes);
  ui.sessionValue.textContent = formatDuration(sample.session_seconds);
  ui.roamingPill.textContent = sample.roaming ? "Роуминг" : "Домашняя сеть";
  ui.roamingPill.classList.toggle("neutral", !sample.roaming);

  const userCount = sample.wifi_users ?? "—";
  const userMax = sample.wifi_users_max ?? "—";
  ui.wifiUsers.textContent = `Устройства: ${userCount}/${userMax}`;
  ui.sessionHealth.textContent = sample.connection_code === 901 ? "Сеанс активен" : (sample.connection || "—");
  updateBattery(sample);
}

function updateBattery(sample) {
  const rawPercent = numericOrNull(sample.battery_percent);
  const percent = rawPercent === null ? null : Math.max(0, Math.min(100, rawPercent));
  const rawLevel = numericOrNull(sample.battery_level);
  const level = rawLevel === null ? null : Math.max(0, Math.min(4, rawLevel));
  const status = numericOrNull(sample.battery_status);

  let stateName = "unknown";
  let statusText = "Нет данных";
  let hintText = "Статус недоступен";

  if (status === 2) {
    stateName = "bad";
    statusText = "Нет батареи";
    hintText = "Батарея не обнаружена";
  } else if (status === 1) {
    stateName = "charging";
    statusText = "Заряжается";
    hintText = "Подключено питание";
  } else if (status === -1 || (percent !== null && percent <= 15)) {
    stateName = "bad";
    statusText = "Низкий заряд";
    hintText = "Нужна зарядка";
  } else if (percent !== null && percent <= 35) {
    stateName = "warn";
    statusText = "Мало заряда";
    hintText = "Скоро зарядить";
  } else if (percent !== null) {
    stateName = "good";
    statusText = status === 0 ? "Батарея активна" : "Заряд в норме";
    hintText = status === 0 ? "Штатная работа" : "Данные роутера";
  }

  ui.batteryCard.classList.remove("unknown", "good", "charging", "warn", "bad");
  ui.batteryCard.classList.add(stateName);
  ui.batteryStatusPill.className = `pill battery-pill ${stateName}`;
  ui.batteryStatusPill.textContent = statusText;
  ui.batteryPercentValue.textContent = percent === null ? "—" : formatNumber(percent);
  ui.batteryFill.style.width = `${percent ?? 0}%`;
  ui.batteryGauge.setAttribute("aria-valuetext", percent === null ? "Нет данных" : `${percent}%`);
  if (percent === null) ui.batteryGauge.removeAttribute("aria-valuenow");
  else ui.batteryGauge.setAttribute("aria-valuenow", String(percent));
  ui.batteryLevelText.textContent = `Уровень: ${level === null ? "—" : formatNumber(level)}/4`;
  ui.batteryHint.textContent = hintText;
}

function updateAssessment(sample) {
  const assessment = sample.assessment ?? {
    level: "warn",
    title: "Нет результата диагностики",
    notes: [],
  };
  ui.assessmentCard.classList.remove("good", "warn", "bad");
  ui.assessmentCard.classList.add(assessment.level || "warn");
  ui.assessmentTitle.textContent = assessment.title || "—";
  ui.assessmentNotes.innerHTML = (assessment.notes ?? [])
    .map((note) => `<li>${escapeHtml(note)}</li>`)
    .join("");
}

function updateLatency(sample) {
  const router = targetById(sample, "router");
  const local = latencyOf(router, "icmp") ?? latencyOf(router, "tcp");
  const external = externalAverage(sample);
  ui.localLatency.textContent = local === null ? "н/д" : `${local} мс`;
  ui.externalLatency.textContent = external === null ? "н/д" : `${external} мс`;
  ui.latencySummary.textContent = external === null ? "—" : `${external} мс`;
}

function targetPresentation(target, mode) {
  const icmp = checkText(target.icmp);
  const tcp = checkText(target.tcp);
  const icmpFiltered = !target.icmp?.ok && target.tcp?.ok;
  const level = target.tcp?.ok
    ? (icmpFiltered ? "warn" : "good")
    : (target.icmp?.ok ? "warn" : "bad");
  const controls = mode === "panel"
    ? `
      <button class="target-card-handle" type="button" title="Переместить внутри панели" aria-label="Переместить маршрут">⠿</button>
      <button class="target-detach-button" type="button" title="Вынести из панели" aria-label="Вынести маршрут из панели">↗</button>`
    : `
      <button class="target-card-handle" type="button" title="Переместить внутри группы" aria-label="Переместить маршрут">⠿</button>
      <button class="target-return-one-button" type="button" title="Вернуть только этот маршрут в основную панель" aria-label="Вернуть маршрут в основную панель">↩</button>`;
  return {
    level,
    html: `${controls}
      <div class="target-head">
        <div>
          <div class="target-name">${escapeHtml(target.label)}</div>
          <div class="target-host">${escapeHtml(target.host)}</div>
        </div>
        <span class="target-status" aria-label="${level}"></span>
      </div>
      <div class="target-values">
        <div class="target-value">
          <span>ICMP</span>
          <b class="${icmpFiltered ? "filtered" : icmp.className}">${icmpFiltered ? "ФИЛЬТР" : icmp.text}</b>
        </div>
        <div class="target-value">
          <span>TCP:${target.tcp_port}</span>
          <b class="${tcp.className}">${tcp.text}</b>
        </div>
      </div>`,
  };
}

function restoreTargetLayoutState() {
  try {
    const saved = JSON.parse(localStorage.getItem(TARGET_LAYOUT_STORAGE_KEY) || "{}");
    const order = Array.isArray(saved.order) ? saved.order.filter((id) => typeof id === "string") : [];
    const groups = Array.isArray(saved.groups)
      ? saved.groups
      : (Array.isArray(saved.detached)
        ? saved.detached.map((id) => ({ id, targets: [id] }))
        : []);
    state.targetLayout = { order, groups: normalizeTargetGroups(groups) };
    if (!Array.isArray(saved.groups) && Array.isArray(saved.detached)) saveTargetLayoutState();
  } catch (_) {
    state.targetLayout = { order: [], groups: [] };
  }
}

function saveTargetLayoutState() {
  try {
    localStorage.setItem(TARGET_LAYOUT_STORAGE_KEY, JSON.stringify(state.targetLayout));
  } catch (_) {
    // Keep the current layout even when persistent browser storage is disabled.
  }
}

function normalizeTargetGroups(groups) {
  const normalized = [];
  const usedGroupIds = new Set();
  const usedTargetIds = new Set();
  (Array.isArray(groups) ? groups : []).forEach((candidate) => {
    if (!candidate || typeof candidate !== "object") return;
    const targets = (Array.isArray(candidate.targets) ? candidate.targets : [])
      .filter((id) => typeof id === "string" && id && !usedTargetIds.has(id));
    if (!targets.length) return;
    let id = typeof candidate.id === "string" && candidate.id ? candidate.id : targets[0];
    const baseId = id;
    let suffix = 2;
    while (usedGroupIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    targets.forEach((targetId) => usedTargetIds.add(targetId));
    usedGroupIds.add(id);
    normalized.push({ id, targets });
  });
  return normalized;
}

function detachedTargetIds() {
  return new Set(state.targetLayout.groups.flatMap((group) => group.targets));
}

function targetGroupById(groupId) {
  return state.targetLayout.groups.find((group) => group.id === groupId) ?? null;
}

function targetGroupForTarget(targetId) {
  return state.targetLayout.groups.find((group) => group.targets.includes(targetId)) ?? null;
}

function createTargetGroupId(seed) {
  const used = new Set(state.targetLayout.groups.map((group) => group.id));
  const base = seed || "route-group";
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function targetGroupElement(groupId) {
  return [...ui.dashboardLayout.querySelectorAll(".detached-target-widget")]
    .find((widget) => widget.dataset.targetGroupId === groupId) ?? null;
}

function setRouteGroupSize(element, count) {
  element.classList.remove("route-size-0", "route-size-1", "route-size-2", "route-size-3", "route-size-4");
  element.classList.add(`route-size-${Math.max(0, Math.min(4, Number(count) || 0))}`);
  element.style.setProperty("--target-columns", String(Math.max(1, Number(count) || 0)));
}

function updateTargetCardElement(card, target, mode, groupId = "") {
  const presentation = targetPresentation(target, mode);
  const wasDragging = card.classList.contains("dragging-target");
  card.className = `target-card ${presentation.level} nested-target-card`;
  if (wasDragging) card.classList.add("dragging-target");
  card.dataset.targetId = target.id;
  card.dataset.targetSource = mode;
  if (groupId) card.dataset.targetGroupId = groupId;
  else delete card.dataset.targetGroupId;
  card.innerHTML = presentation.html;
  card.draggable = state.layoutEditing;
  setupNestedTargetCard(card);
}

function setupNestedTargetCard(card) {
  if (card.dataset.targetDragReady !== "true") {
    card.dataset.targetDragReady = "true";
    card.addEventListener("dragstart", (event) => {
      if (!state.layoutEditing) {
        event.preventDefault();
        return;
      }
      event.stopPropagation();
      const source = card.dataset.targetSource === "group" ? "group-card" : "panel";
      activeTargetDrag = {
        id: card.dataset.targetId,
        source,
        groupId: card.dataset.targetGroupId || null,
      };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", `target:${card.dataset.targetId}`);
      card.classList.add("dragging-target");
      card.parentElement?.classList.add("target-drag-active");
    });
    card.addEventListener("dragend", (event) => {
      event.stopPropagation();
      card.classList.remove("dragging-target");
      targetDropContainers().forEach((container) => {
        container.classList.remove("target-drag-active", "target-drop-active");
      });
      clearTargetDropMarkers();
      activeTargetDrag = null;
      scheduleMasonryLayout();
    });
  }
  card.querySelector(".target-detach-button")?.addEventListener("click", (event) => {
    event.stopPropagation();
    detachTarget(card.dataset.targetId);
  });
  card.querySelector(".target-return-one-button")?.addEventListener("click", (event) => {
    event.stopPropagation();
    attachTarget(card.dataset.targetId);
  });
}

function ensureDetachedTargetGroup(group) {
  const layoutId = `target-${group.id}`;
  let widget = targetGroupElement(group.id);
  let created = false;
  if (!widget) {
    created = true;
    widget = document.createElement("article");
    widget.className = "layout-widget layout-route-group route-size-1 panel detached-target-widget";
    widget.dataset.layoutId = layoutId;
    widget.dataset.targetGroupId = group.id;
    widget.innerHTML = `
      <div class="detached-target-heading">
        <div>
          <div class="eyebrow">Проверка маршрутов</div>
          <h2>ICMP + TCP без ложных тревог</h2>
          <span>TCP: порт 53 · роутер: порт 80</span>
        </div>
        <button class="target-return-button" type="button" title="Вернуть всю группу в основную панель">↩ Вся группа</button>
      </div>
      <div class="detached-target-body"></div>`;
    ui.dashboardLayout.append(widget);
    prepareLayoutWidget(widget);
    masonryObserver?.observe(widget);
    widget.querySelector(".target-return-button")?.addEventListener("click", (event) => {
      event.stopPropagation();
      attachTargetGroup(widget.dataset.targetGroupId);
    });
    setupDetachedTargetGroupEditor(widget.querySelector(".detached-target-body"));
  }

  const body = widget.querySelector(".detached-target-body");
  group.targets.forEach((targetId) => {
    const target = latestTargets.get(targetId);
    if (!target) return;
    let card = [...body.querySelectorAll(":scope > .target-card")]
      .find((candidate) => candidate.dataset.targetId === targetId);
    if (!card) {
      card = document.createElement("article");
      body.append(card);
    }
    updateTargetCardElement(card, target, "group", group.id);
    if (!activeTargetDrag) body.append(card);
  });
  body.querySelectorAll(":scope > .target-card").forEach((card) => {
    if (!group.targets.includes(card.dataset.targetId)) card.remove();
  });
  setRouteGroupSize(widget, group.targets.length);
  widget.draggable = state.layoutEditing;
  return { widget, created };
}

function renderTargetLayout() {
  const availableIds = [...latestTargets.keys()];
  const order = [...state.targetLayout.order, ...availableIds]
    .filter((id, index, values) => latestTargets.has(id) && values.indexOf(id) === index);
  const groups = normalizeTargetGroups(state.targetLayout.groups)
    .map((group) => ({
      id: group.id,
      targets: group.targets.filter((id) => latestTargets.has(id)),
    }))
    .filter((group) => group.targets.length);
  state.targetLayout.order = order;
  state.targetLayout.groups = groups;
  const detached = detachedTargetIds();

  let createdDetachedGroup = false;
  order.forEach((id) => {
    const target = latestTargets.get(id);
    if (detached.has(id)) {
      ui.targetGrid.querySelector(`:scope > [data-target-id="${id}"]`)?.remove();
      return;
    }

    let card = ui.targetGrid.querySelector(`:scope > [data-target-id="${id}"]`);
    if (!card) {
      card = document.createElement("article");
      ui.targetGrid.append(card);
    }
    updateTargetCardElement(card, target, "panel");
    if (!activeTargetDrag) ui.targetGrid.append(card);
  });

  ui.targetGrid.querySelectorAll(":scope > .target-card").forEach((card) => {
    if (!order.includes(card.dataset.targetId) || detached.has(card.dataset.targetId)) card.remove();
  });
  groups.forEach((group) => {
    const { created } = ensureDetachedTargetGroup(group);
    createdDetachedGroup ||= created;
  });
  const groupIds = new Set(groups.map((group) => group.id));
  let widgetGroupsChanged = false;
  ui.dashboardLayout.querySelectorAll(".detached-target-widget").forEach((widget) => {
    if (!groupIds.has(widget.dataset.targetGroupId)) {
      widgetGroupsChanged = forgetWidgetLayoutReference(widget.dataset.layoutId, false) || widgetGroupsChanged;
      masonryObserver?.unobserve(widget);
      widget.remove();
    }
  });
  if (widgetGroupsChanged) saveWidgetGroupState();

  const attachedCount = order.filter((id) => !detached.has(id)).length;
  const targetsPanel = layoutWidgetById("targets");
  if (targetsPanel) setRouteGroupSize(targetsPanel, attachedCount);
  ui.targetGrid.style.setProperty("--target-columns", String(Math.max(1, attachedCount)));

  applyWidgetGroups();
  if (createdDetachedGroup && storedLayoutOrder.length) applyLayoutOrder(storedLayoutOrder);
  scheduleMasonryLayout();
}

function updateTargets(sample) {
  latestTargets = new Map((sample.targets ?? []).map((target) => [target.id, target]));
  renderTargetLayout();
}

function renderHistory() {
  const samples = state.samples.slice(-18).reverse();
  ui.sampleCount.textContent = `${state.samples.length} измерений`;
  if (!samples.length) {
    ui.historyBody.innerHTML = '<tr><td colspan="7" class="empty-cell">Ожидание первого измерения…</td></tr>';
    return;
  }

  ui.historyBody.innerHTML = samples.map((sample) => {
    const router = targetById(sample, "router");
    const routerMs = latencyOf(router, "icmp") ?? latencyOf(router, "tcp");
    const externalMs = externalAverage(sample);
    const assessment = sample.assessment ?? {};
    return `
      <tr>
        <td>${formatClock(sample.timestamp)}</td>
        <td>${sample.signal_icon ?? "—"}/5 · ${sample.signal_strength ?? "—"}%</td>
        <td>${formatNumber(sample.download_mbps)}</td>
        <td>${formatNumber(sample.upload_mbps)}</td>
        <td>${routerMs === null ? "LOSS" : `${routerMs} мс`}</td>
        <td>${externalMs === null ? "LOSS" : `${externalMs} мс`}</td>
        <td><span class="status-tag ${escapeHtml(assessment.level || "warn")}">${escapeHtml(assessment.title || "—")}</span></td>
      </tr>`;
  }).join("");
}

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width, height };
}

function roundedMax(value) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function percentile(values, fraction) {
  const sorted = values
    .filter((value) => Number.isFinite(Number(value)))
    .map(Number)
    .sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function numericOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function drawAxes(context, width, height, padding, options) {
  const {
    leftMax,
    leftCaption,
    rightMax = null,
    rightCaption = "",
    timestamps = [],
  } = options;
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  context.save();
  context.strokeStyle = "rgba(255,255,255,.055)";
  context.fillStyle = "rgba(135,146,167,.7)";
  context.lineWidth = 1;
  context.font = "9px Segoe UI, sans-serif";
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (let i = 0; i <= 4; i += 1) {
    const y = padding.top + (plotHeight * i) / 4;
    context.beginPath();
    context.moveTo(padding.left, y + 0.5);
    context.lineTo(padding.left + plotWidth, y + 0.5);
    context.stroke();
    const leftValue = leftMax * (1 - i / 4);
    context.fillText(formatNumber(leftValue), padding.left - 7, y);
    if (rightMax !== null) {
      const rightValue = rightMax * (1 - i / 4);
      context.textAlign = "left";
      context.fillText(formatNumber(rightValue), width - padding.right + 7, y);
      context.textAlign = "right";
    }
  }

  context.textBaseline = "top";
  context.textAlign = "left";
  context.fillStyle = "rgba(135,146,167,.82)";
  context.fillText(leftCaption, 2, 0);
  if (rightMax !== null) {
    context.textAlign = "right";
    context.fillText(rightCaption, width - 2, 0);
  }

  if (timestamps.length) {
    const labels = [
      { index: 0, x: padding.left, align: "left" },
      { index: Math.floor((timestamps.length - 1) / 2), x: padding.left + plotWidth / 2, align: "center" },
      { index: timestamps.length - 1, x: padding.left + plotWidth, align: "right" },
    ];
    context.textBaseline = "bottom";
    context.fillStyle = "rgba(95,107,128,.82)";
    labels.forEach(({ index, x, align }) => {
      context.textAlign = align;
      context.fillText(formatClock(timestamps[index]), x, height - 1);
    });
  }
  context.restore();
}

function splitSegments(points) {
  const segments = [];
  let segment = [];
  points.forEach((point) => {
    if (point) segment.push(point);
    else if (segment.length) {
      segments.push(segment);
      segment = [];
    }
  });
  if (segment.length) segments.push(segment);
  return segments;
}

function traceSegment(context, segment, stepped, connectFromCurrent = false) {
  if (!segment.length) return;
  if (connectFromCurrent) context.lineTo(segment[0].x, segment[0].y);
  else context.moveTo(segment[0].x, segment[0].y);
  for (let index = 1; index < segment.length; index += 1) {
    const previous = segment[index - 1];
    const point = segment[index];
    if (stepped) {
      const midpoint = (previous.x + point.x) / 2;
      context.lineTo(midpoint, previous.y);
      context.lineTo(midpoint, point.y);
    }
    context.lineTo(point.x, point.y);
  }
}

function drawSeries(context, values, geometry, maxValue, color, options = {}) {
  const {
    fill = false,
    dashed = false,
    stepped = false,
    clipMarkers = false,
  } = options;
  const { left, top, width, height } = geometry;
  const denominator = Math.max(1, values.length - 1);
  const points = values.map((value, index) => {
    if (value === null || !Number.isFinite(Number(value))) return null;
    const numeric = Number(value);
    const x = left + (index / denominator) * width;
    const y = top + height - (Math.min(numeric, maxValue) / maxValue) * height;
    return { x, y, clipped: numeric > maxValue };
  });
  const segments = splitSegments(points);

  context.save();
  context.lineJoin = "round";
  context.lineCap = "round";

  if (fill) {
    const gradient = context.createLinearGradient(0, top, 0, top + height);
    gradient.addColorStop(0, `${color}24`);
    gradient.addColorStop(1, `${color}00`);
    context.fillStyle = gradient;
    segments.forEach((segment) => {
      if (segment.length < 2) return;
      context.beginPath();
      context.moveTo(segment[0].x, top + height);
      traceSegment(context, segment, stepped, true);
      context.lineTo(segment.at(-1).x, top + height);
      context.closePath();
      context.fill();
    });
  }

  context.lineWidth = dashed ? 1.7 : 2;
  context.strokeStyle = color;
  context.shadowColor = color;
  context.shadowBlur = dashed ? 3 : 7;
  context.setLineDash(dashed ? [7, 5] : []);
  context.beginPath();
  segments.forEach((segment) => traceSegment(context, segment, stepped));
  context.stroke();
  context.setLineDash([]);
  context.shadowBlur = 0;

  if (clipMarkers) {
    context.fillStyle = "#ff9a62";
    points.filter((point) => point?.clipped).forEach((point) => {
      context.beginPath();
      context.moveTo(point.x - 4, top + 1);
      context.lineTo(point.x + 4, top + 1);
      context.lineTo(point.x, top + 7);
      context.closePath();
      context.fill();
    });
  }
  context.restore();
}

function drawSpeedChart() {
  const samples = state.samples.slice(-120);
  ui.speedChartEmpty.hidden = samples.length >= 2;
  const { context, width, height } = prepareCanvas(ui.speedChart);
  context.clearRect(0, 0, width, height);
  if (samples.length < 2) return;

  const download = samples.map((sample) => Number(sample.download_mbps) || 0);
  const upload = samples.map((sample) => Number(sample.upload_mbps) || 0);
  const maxValue = roundedMax(Math.max(1, ...download, ...upload) * 1.08);
  const padding = { left: 45, right: 10, top: 18, bottom: 28 };
  drawAxes(context, width, height, padding, {
    leftMax: maxValue,
    leftCaption: "Мбит/с",
    timestamps: samples.map((sample) => sample.timestamp),
  });
  const geometry = {
    left: padding.left,
    top: padding.top,
    width: width - padding.left - padding.right,
    height: height - padding.top - padding.bottom,
  };
  drawSeries(context, download, geometry, maxValue, "#61d9ff", { fill: true });
  drawSeries(context, upload, geometry, maxValue, "#6f8dff");
  ui.speedChart._chartMeta = {
    samples,
    padding,
    tooltip: (sample) => `
      <strong>${formatClock(sample.timestamp)}</strong>
      <span>Загрузка <b>${formatNumber(sample.download_mbps)} Мбит/с</b></span>
      <span>Отдача <b>${formatNumber(sample.upload_mbps)} Мбит/с</b></span>`,
  };
}

function drawLatencyChart() {
  const samples = state.samples.slice(-120);
  ui.latencyChartEmpty.hidden = samples.length >= 2;
  const { context, width, height } = prepareCanvas(ui.latencyChart);
  context.clearRect(0, 0, width, height);
  if (samples.length < 2) return;

  const latency = samples.map((sample) => {
    const values = (sample.targets ?? [])
      .filter((target) => target.id !== "router")
      .map((target) => latencyOf(target, "tcp"))
      .filter((value) => value !== null);
    return values.length
      ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
      : null;
  });
  const signal = samples.map((sample) => numericOrNull(sample.signal_strength));
  const validLatency = latency.filter((value) => value !== null);
  const observedMax = Math.max(100, ...validLatency);
  const softLimit = Math.max(100, percentile(validLatency, 0.9) * 1.35);
  const maxLatency = roundedMax(Math.min(observedMax, softLimit));
  const padding = { left: 48, right: 42, top: 18, bottom: 28 };
  drawAxes(context, width, height, padding, {
    leftMax: maxLatency,
    leftCaption: "TCP, мс",
    rightMax: 100,
    rightCaption: "Сигнал, %",
    timestamps: samples.map((sample) => sample.timestamp),
  });
  const geometry = {
    left: padding.left,
    top: padding.top,
    width: width - padding.left - padding.right,
    height: height - padding.top - padding.bottom,
  };
  drawSeries(context, latency, geometry, maxLatency, "#5ae6a8", {
    fill: true,
    clipMarkers: true,
  });
  drawSeries(context, signal, geometry, 100, "#ffd66b", {
    dashed: true,
    stepped: true,
  });
  ui.latencyChart._chartMeta = {
    samples,
    padding,
    tooltip: (sample) => {
      const tcp = (() => {
        const values = (sample.targets ?? [])
          .filter((target) => target.id !== "router")
          .map((target) => latencyOf(target, "tcp"))
          .filter((value) => value !== null);
        return values.length
          ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
          : null;
      })();
      return `
        <strong>${formatClock(sample.timestamp)}</strong>
        <span>TCP <b>${tcp === null ? "LOSS" : `${tcp} мс`}</b></span>
        <span>Сигнал <b>${sample.signal_strength ?? "—"}%</b></span>`;
    },
  };
}

function drawCharts() {
  drawSpeedChart();
  drawLatencyChart();
}

function setupChartTooltip(canvas, tooltip) {
  canvas.addEventListener("pointermove", (event) => {
    const meta = canvas._chartMeta;
    if (!meta?.samples?.length) {
      tooltip.hidden = true;
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const plotWidth = rect.width - meta.padding.left - meta.padding.right;
    const rawX = event.clientX - rect.left;
    const plotX = Math.max(meta.padding.left, Math.min(rect.width - meta.padding.right, rawX));
    const ratio = plotWidth > 0 ? (plotX - meta.padding.left) / plotWidth : 0;
    const index = Math.max(0, Math.min(
      meta.samples.length - 1,
      Math.round(ratio * (meta.samples.length - 1)),
    ));

    tooltip.innerHTML = meta.tooltip(meta.samples[index]);
    tooltip.style.left = `${Math.max(72, Math.min(rect.width - 72, plotX))}px`;
    tooltip.style.top = `${Math.max(86, event.clientY - rect.top)}px`;
    tooltip.hidden = false;
  });

  canvas.addEventListener("pointerleave", () => {
    tooltip.hidden = true;
  });
}

function renderSample(sample) {
  updateSignal(sample);
  updateMetrics(sample);
  updateAssessment(sample);
  updateLatency(sample);
  updateTargets(sample);
  renderHistory();
  drawCharts();
  scheduleMasonryLayout();

  if (sample.router_ok) {
    setLiveState("", "В эфире");
    ui.errorBanner.hidden = true;
  } else {
    setLiveState("offline", "Нет роутера");
    ui.errorTitle.textContent = "Нет данных от роутера";
    ui.errorText.textContent = (sample.errors ?? []).join(" · ") || "Проверьте адрес и подключение к Wi‑Fi.";
    ui.errorBanner.hidden = false;
  }
  ui.lastUpdated.textContent = `Обновлено ${formatClock(sample.timestamp)}`;
}

function appendSample(sample) {
  const last = state.samples.at(-1);
  if (!last || last.timestamp !== sample.timestamp) state.samples.push(sample);
  if (state.samples.length > state.settings.history_limit) {
    state.samples = state.samples.slice(-state.settings.history_limit);
  }
}

function scheduleNext() {
  clearTimeout(state.timer);
  if (!state.paused) {
    state.timer = setTimeout(requestSnapshot, state.settings.interval_ms);
  }
}

async function requestSnapshot() {
  if (state.busy) return;
  state.busy = true;
  if (!state.paused) setLiveState("waiting", "Измерение");
  try {
    const sample = await fetchJson("/api/snapshot");
    appendSample(sample);
    renderSample(sample);
    if (state.paused) setLiveState("paused", "Пауза");
  } catch (error) {
    setLiveState("offline", "Ошибка");
    ui.errorTitle.textContent = "Ошибка обновления";
    ui.errorText.textContent = error.message;
    ui.errorBanner.hidden = false;
  } finally {
    state.busy = false;
    scheduleNext();
  }
}

function setPaused(paused) {
  state.paused = paused;
  clearTimeout(state.timer);
  ui.pauseIcon.textContent = paused ? "▶" : "Ⅱ";
  ui.pauseText.textContent = paused ? "Продолжить" : "Пауза";
  if (paused) {
    setLiveState("paused", "Пауза");
  } else {
    requestSnapshot();
  }
}

function fillSettingsForm() {
  ui.routerUrlInput.value = state.settings.router_url;
  ui.intervalInput.value = String(state.settings.interval_ms);
  ui.timeoutInput.value = String(state.settings.ping_timeout_ms);
  ui.historyLimitInput.value = String(state.settings.history_limit);
  ui.settingsError.hidden = true;
}

function openSettings() {
  fillSettingsForm();
  ui.settingsDialog.showModal();
}

function closeSettings() {
  ui.settingsDialog.close();
}

function layoutWidgets() {
  return [...ui.dashboardLayout.querySelectorAll(":scope > .layout-widget")];
}

function allDashboardWidgets() {
  return [...ui.dashboardLayout.querySelectorAll(".layout-widget")];
}

function contentDashboardWidgets() {
  return allDashboardWidgets().filter((widget) => !widget.classList.contains("dashboard-widget-group"));
}

function layoutWidgetById(layoutId) {
  return allDashboardWidgets().find((widget) => widget.dataset.layoutId === layoutId) ?? null;
}

function topLevelWidgetOwner(widget) {
  if (!widget) return null;
  if (widget.classList.contains("dashboard-widget-group")) return widget;
  return widget.closest(".dashboard-widget-group") ?? widget;
}

function normalizeWidgetGroupName(value) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 64) : "";
  return name || DEFAULT_WIDGET_GROUP_NAME;
}

function normalizeRowsForMembers(rows, members) {
  const allowed = new Set(members);
  const used = new Set();
  const normalized = [];
  (Array.isArray(rows) ? rows : []).forEach((candidate) => {
    if (!Array.isArray(candidate)) return;
    const row = candidate.filter((id) => allowed.has(id) && !used.has(id));
    if (!row.length) return;
    row.forEach((id) => used.add(id));
    normalized.push(row);
  });
  const missing = members.filter((id) => !used.has(id));
  if (missing.length) {
    if (normalized.length) normalized[normalized.length - 1].push(...missing);
    else normalized.push(missing);
  }
  return normalized;
}

function normalizeWidgetGroups(groups) {
  const normalized = [];
  const usedGroups = new Set();
  const usedMembers = new Set();
  (Array.isArray(groups) ? groups : []).forEach((candidate) => {
    if (!candidate || typeof candidate !== "object") return;
    const rowMembers = (Array.isArray(candidate.rows) ? candidate.rows : [])
      .flatMap((row) => Array.isArray(row) ? row : []);
    const members = [...(Array.isArray(candidate.members) ? candidate.members : []), ...rowMembers]
      .filter((id) => typeof id === "string" && id && !id.startsWith("widget-group-") && !usedMembers.has(id));
    const uniqueMembers = members.filter((id, index) => members.indexOf(id) === index);
    if (uniqueMembers.length < 2) return;
    let id = typeof candidate.id === "string" && candidate.id ? candidate.id : `group-${uniqueMembers[0]}`;
    const base = id;
    let suffix = 2;
    while (usedGroups.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    uniqueMembers.forEach((memberId) => usedMembers.add(memberId));
    usedGroups.add(id);
    normalized.push({
      id,
      name: normalizeWidgetGroupName(candidate.name),
      members: uniqueMembers,
      rows: normalizeRowsForMembers(candidate.rows, uniqueMembers),
    });
  });
  return normalized;
}

function restoreWidgetGroupState() {
  try {
    const saved = JSON.parse(localStorage.getItem(WIDGET_GROUP_STORAGE_KEY) || "{}");
    state.widgetLayout.groups = normalizeWidgetGroups(saved.groups);
  } catch (_) {
    state.widgetLayout = { groups: [] };
  }
}

function saveWidgetGroupState() {
  state.widgetLayout.groups = normalizeWidgetGroups(state.widgetLayout.groups);
  try {
    localStorage.setItem(WIDGET_GROUP_STORAGE_KEY, JSON.stringify(state.widgetLayout));
  } catch (_) {
    // Grouping still works for the current page when storage is unavailable.
  }
}

function widgetGroupById(groupId) {
  return state.widgetLayout.groups.find((group) => group.id === groupId) ?? null;
}

function widgetGroupForLayout(layoutId) {
  return state.widgetLayout.groups.find((group) => group.members.includes(layoutId)) ?? null;
}

function removeWidgetGroupMembers(group, memberIds) {
  const removing = memberIds instanceof Set ? memberIds : new Set(memberIds);
  group.members = group.members.filter((id) => !removing.has(id));
  group.rows = normalizeRowsForMembers(
    group.rows.map((row) => row.filter((id) => !removing.has(id))),
    group.members,
  );
}

function widgetGroupRowIndex(group, layoutId) {
  return group.rows.findIndex((row) => row.includes(layoutId));
}

function insertRowsIntoWidgetGroup(group, incomingRows, placement = null) {
  const incoming = incomingRows
    .map((row) => row.filter((id) => group.members.includes(id)))
    .filter((row) => row.length);
  if (!incoming.length) return;
  group.rows = normalizeRowsForMembers(group.rows, group.members.filter((id) => !incoming.flat().includes(id)));
  const targetId = placement?.targetId;
  const rowIndex = targetId ? widgetGroupRowIndex(group, targetId) : -1;
  if (placement?.axis === "vertical" && rowIndex >= 0) {
    group.rows.splice(rowIndex + (placement.side === "after" ? 1 : 0), 0, ...incoming);
  } else if (placement?.axis === "vertical") {
    group.rows.push(...incoming);
  } else if (rowIndex >= 0) {
    const targetRow = group.rows[rowIndex];
    const targetIndex = targetRow.indexOf(targetId);
    const insertion = incoming.flat();
    targetRow.splice(targetIndex + (placement?.side === "after" ? 1 : 0), 0, ...insertion);
  } else if (group.rows.length) {
    group.rows[group.rows.length - 1].push(...incoming.flat());
  } else {
    group.rows.push(...incoming);
  }
  group.rows = normalizeRowsForMembers(group.rows, group.members);
}

function forgetWidgetLayoutReference(layoutId, persist = true) {
  let changed = false;
  state.widgetLayout.groups.forEach((group) => {
    const filtered = group.members.filter((id) => id !== layoutId);
    if (filtered.length !== group.members.length) changed = true;
    removeWidgetGroupMembers(group, new Set([layoutId]));
  });
  state.widgetLayout.groups = state.widgetLayout.groups.filter((group) => group.members.length >= 2);
  if (changed && persist) saveWidgetGroupState();
  return changed;
}

function createWidgetGroupId(seed = "panels") {
  const used = new Set(state.widgetLayout.groups.map((group) => group.id));
  const base = `group-${seed}`;
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

function dashboardGroupElement(groupId) {
  return [...ui.dashboardLayout.querySelectorAll(".dashboard-widget-group")]
    .find((widget) => widget.dataset.widgetGroupId === groupId) ?? null;
}

function widgetPreferredSpan(widget, mode = "wide") {
  if (widget.classList.contains("metric-card")) return mode === "narrow" ? 6 : 4;
  if (widget.classList.contains("layout-half")) return mode === "wide" ? 10 : 6;
  if (widget.classList.contains("layout-full")) return mode === "wide" ? 20 : 12;
  if (widget.classList.contains("layout-route-group")) {
    const sizeClass = [...widget.classList].find((name) => /^route-size-[0-4]$/.test(name));
    const count = Math.max(1, Number(sizeClass?.at(-1)) || 0);
    if (mode !== "wide") return count === 1 ? 6 : 12;
    return count * 5;
  }
  return mode === "wide" ? 20 : 12;
}

function updateDashboardGroupSize(wrapper, rows) {
  const widestRow = (mode, limit) => Math.max(1, Math.min(limit, Math.max(1, ...rows.map((row) => (
    row.reduce((sum, member) => sum + widgetPreferredSpan(member, mode), 0)
  )))));
  const wideColumns = widestRow("wide", 20);
  const compactColumns = widestRow("compact", 12);
  const narrowColumns = widestRow("narrow", 12);
  wrapper.style.setProperty("--widget-group-span", String(wideColumns));
  wrapper.style.setProperty("--widget-group-columns", String(wideColumns));
  wrapper.style.setProperty("--widget-group-span-compact", String(compactColumns));
  wrapper.style.setProperty("--widget-group-columns-compact", String(compactColumns));
  wrapper.style.setProperty("--widget-group-span-narrow", String(narrowColumns));
  wrapper.style.setProperty("--widget-group-columns-narrow", String(narrowColumns));
  const count = wrapper.querySelector(".dashboard-group-count");
  const members = rows.flat();
  if (count) count.textContent = `${members.length} ${members.length === 1 ? "панель" : members.length < 5 ? "панели" : "панелей"}`;
}

function commitDashboardGroupRename(wrapper, value) {
  const group = widgetGroupById(wrapper?.dataset.widgetGroupId);
  if (!group || !wrapper) return;
  group.name = normalizeWidgetGroupName(value);
  wrapper.querySelector(".dashboard-group-name").textContent = group.name;
  const input = wrapper.querySelector(".dashboard-group-name-input");
  input.value = group.name;
  input.hidden = true;
  wrapper.querySelector(".dashboard-group-name")?.removeAttribute("hidden");
  wrapper.querySelector(".dashboard-group-rename")?.removeAttribute("hidden");
  saveWidgetGroupState();
}

function startDashboardGroupRename(wrapper) {
  const group = widgetGroupById(wrapper?.dataset.widgetGroupId);
  if (!group || !wrapper) return;
  const label = wrapper.querySelector(".dashboard-group-name");
  const input = wrapper.querySelector(".dashboard-group-name-input");
  const button = wrapper.querySelector(".dashboard-group-rename");
  label.hidden = true;
  button.hidden = true;
  input.hidden = false;
  input.value = group.name;
  input.focus();
  input.select();
}

function ensureDashboardGroup(group) {
  let wrapper = dashboardGroupElement(group.id);
  if (wrapper) return wrapper;
  wrapper = document.createElement("section");
  wrapper.className = "layout-widget dashboard-widget-group";
  wrapper.dataset.layoutId = `widget-group-${group.id}`;
  wrapper.dataset.widgetGroupId = group.id;
  wrapper.innerHTML = `
    <div class="dashboard-group-heading">
      <div class="dashboard-group-title">
        <div class="eyebrow">Группа</div>
        <div class="dashboard-group-name-editor">
          <strong class="dashboard-group-name"></strong>
          <input class="dashboard-group-name-input" type="text" maxlength="64" aria-label="Название группы" hidden>
          <button class="dashboard-group-rename" type="button" title="Переименовать группу" aria-label="Переименовать группу">✎</button>
        </div>
        <span class="dashboard-group-count">0 панелей</span>
      </div>
      <button class="dashboard-group-release" type="button" title="Разгруппировать все панели">Разгруппировать</button>
    </div>
    <div class="dashboard-group-body"></div>`;
  ui.dashboardLayout.append(wrapper);
  prepareLayoutWidget(wrapper);
  masonryObserver?.observe(wrapper);
  wrapper.querySelector(".dashboard-group-release")?.addEventListener("click", (event) => {
    event.stopPropagation();
    ungroupDashboardGroup(wrapper.dataset.widgetGroupId);
  });
  wrapper.querySelector(".dashboard-group-rename")?.addEventListener("click", (event) => {
    event.stopPropagation();
    startDashboardGroupRename(wrapper);
  });
  const nameInput = wrapper.querySelector(".dashboard-group-name-input");
  nameInput?.addEventListener("click", (event) => event.stopPropagation());
  nameInput?.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      commitDashboardGroupRename(wrapper, nameInput.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      nameInput.value = widgetGroupById(wrapper.dataset.widgetGroupId)?.name ?? DEFAULT_WIDGET_GROUP_NAME;
      commitDashboardGroupRename(wrapper, nameInput.value);
    }
  });
  nameInput?.addEventListener("blur", () => {
    if (!nameInput.hidden) commitDashboardGroupRename(wrapper, nameInput.value);
  });
  return wrapper;
}

function addDashboardUngroupControl(widget, groupId) {
  widget.dataset.dashboardGroupId = groupId;
  let button = widget.querySelector(":scope > .dashboard-ungroup-button");
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "dashboard-ungroup-button";
    button.textContent = "↗";
    button.title = "Вынести панель из группы";
    button.setAttribute("aria-label", "Вынести панель из группы");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      detachWidgetFromDashboardGroup(widget.dataset.layoutId);
    });
    widget.append(button);
  }
}

function removeDashboardUngroupControl(widget) {
  delete widget.dataset.dashboardGroupId;
  widget.querySelector(":scope > .dashboard-ungroup-button")?.remove();
}

function applyWidgetGroups() {
  state.widgetLayout.groups = normalizeWidgetGroups(state.widgetLayout.groups);
  const desiredGroups = new Map(state.widgetLayout.groups.map((group) => [group.id, group]));

  [...ui.dashboardLayout.querySelectorAll(".dashboard-widget-group")].forEach((wrapper) => {
    if (desiredGroups.has(wrapper.dataset.widgetGroupId)) return;
    const body = wrapper.querySelector(":scope > .dashboard-group-body");
    [...(body?.querySelectorAll(".layout-widget") ?? [])].forEach((child) => {
      ui.dashboardLayout.insertBefore(child, wrapper);
    });
    masonryObserver?.unobserve(wrapper);
    wrapper.remove();
  });

  const widgets = new Map(contentDashboardWidgets().map((widget) => [widget.dataset.layoutId, widget]));
  const desiredMembership = new Map();
  state.widgetLayout.groups.forEach((group) => {
    group.members.forEach((layoutId) => desiredMembership.set(layoutId, group.id));
  });

  widgets.forEach((widget, layoutId) => {
    const currentGroupId = widget.closest(".dashboard-widget-group")?.dataset.widgetGroupId ?? null;
    const desiredGroupId = desiredMembership.get(layoutId) ?? null;
    if (currentGroupId && currentGroupId !== desiredGroupId) ui.dashboardLayout.append(widget);
    if (!desiredGroupId) removeDashboardUngroupControl(widget);
  });

  state.widgetLayout.groups.forEach((group) => {
    const available = group.members.map((id) => widgets.get(id)).filter(Boolean);
    let wrapper = dashboardGroupElement(group.id);
    if (!available.length) {
      if (wrapper) {
        masonryObserver?.unobserve(wrapper);
        wrapper.remove();
      }
      return;
    }
    wrapper = wrapper ?? ensureDashboardGroup(group);
    const body = wrapper.querySelector(":scope > .dashboard-group-body");
    wrapper.querySelector(".dashboard-group-name").textContent = group.name;
    const nameInput = wrapper.querySelector(".dashboard-group-name-input");
    if (nameInput.hidden) nameInput.value = group.name;
    const availableById = new Map(available.map((widget) => [widget.dataset.layoutId, widget]));
    const visibleRows = group.rows
      .map((row) => row.map((id) => availableById.get(id)).filter(Boolean))
      .filter((row) => row.length);
    body.replaceChildren();
    visibleRows.forEach((rowWidgets) => {
      const row = document.createElement("div");
      row.className = "dashboard-group-row";
      rowWidgets.forEach((widget) => {
        addDashboardUngroupControl(widget, group.id);
        row.append(widget);
        prepareLayoutWidget(widget);
        widget.draggable = state.layoutEditing;
      });
      body.append(row);
    });
    updateDashboardGroupSize(wrapper, visibleRows);
    wrapper.draggable = state.layoutEditing;
  });

  scheduleMasonryLayout();
}

function saveDashboardGroupMemberOrder(groupId) {
  const group = widgetGroupById(groupId);
  const wrapper = dashboardGroupElement(groupId);
  if (!group || !wrapper) return;
  const rows = [...wrapper.querySelectorAll(":scope > .dashboard-group-body > .dashboard-group-row")]
    .map((row) => [...row.querySelectorAll(":scope > .layout-widget")].map((widget) => widget.dataset.layoutId))
    .filter((row) => row.length);
  const visible = rows.flat();
  group.members = [...visible, ...group.members.filter((id) => !visible.includes(id))];
  group.rows = normalizeRowsForMembers(rows, group.members);
  saveWidgetGroupState();
}

function ungroupDashboardGroup(groupId) {
  if (!widgetGroupById(groupId)) return;
  state.widgetLayout.groups = state.widgetLayout.groups.filter((group) => group.id !== groupId);
  saveWidgetGroupState();
  applyWidgetGroups();
  saveLayoutOrder();
  requestAnimationFrame(drawCharts);
}

function detachWidgetFromDashboardGroup(layoutId, placement = null) {
  const group = widgetGroupForLayout(layoutId);
  if (!group) return;
  const sourceWrapper = dashboardGroupElement(group.id);
  removeWidgetGroupMembers(group, new Set([layoutId]));
  if (group.members.length < 2) {
    state.widgetLayout.groups = state.widgetLayout.groups.filter((candidate) => candidate.id !== group.id);
  }
  saveWidgetGroupState();
  applyWidgetGroups();
  const widget = layoutWidgetById(layoutId);
  const remainingWrapper = dashboardGroupElement(group.id);
  if (widget && placement) insertWidgetAtPoint(widget, placement.x, placement.y);
  else if (widget && remainingWrapper) ui.dashboardLayout.insertBefore(widget, remainingWrapper.nextSibling);
  else if (widget && sourceWrapper?.isConnected) ui.dashboardLayout.insertBefore(widget, sourceWrapper.nextSibling);
  saveLayoutOrder();
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
}

function groupDashboardWidgets(drag, intent) {
  if (!drag || intent?.type !== "group") return;
  const sourceGroup = drag.isGroup ? widgetGroupById(drag.groupId) : null;
  const sourceMembers = sourceGroup ? [...sourceGroup.members] : [drag.layoutId];
  const sourceRows = sourceGroup ? sourceGroup.rows.map((row) => [...row]) : [[drag.layoutId]];
  const targetGroup = intent.targetGroupId ? widgetGroupById(intent.targetGroupId) : null;
  const targetWidget = intent.targetLayoutId ? layoutWidgetById(intent.targetLayoutId) : null;
  if (!sourceMembers.length || (targetWidget && sourceMembers.includes(targetWidget.dataset.layoutId))) return;
  if (targetGroup && sourceGroup?.id === targetGroup.id) return;

  const targetOwner = topLevelWidgetOwner(targetGroup ? dashboardGroupElement(targetGroup.id) : targetWidget);
  const nextLayoutId = targetOwner?.nextElementSibling?.dataset.layoutId ?? null;
  const moving = new Set(sourceMembers);

  if (targetGroup) {
    state.widgetLayout.groups.forEach((group) => {
      if (group.id !== targetGroup.id) removeWidgetGroupMembers(group, moving);
    });
    state.widgetLayout.groups = state.widgetLayout.groups.filter((group) => group.id === targetGroup.id || group.members.length >= 2);
    removeWidgetGroupMembers(targetGroup, moving);
    targetGroup.members.push(...sourceMembers.filter((id) => !targetGroup.members.includes(id)));
    insertRowsIntoWidgetGroup(targetGroup, sourceRows, intent.placement);
  } else if (targetWidget) {
    const targetId = targetWidget.dataset.layoutId;
    const removing = new Set([...sourceMembers, targetId]);
    state.widgetLayout.groups.forEach((group) => {
      removeWidgetGroupMembers(group, removing);
    });
    state.widgetLayout.groups = state.widgetLayout.groups.filter((group) => group.members.length >= 2);
    const id = sourceGroup?.id ?? createWidgetGroupId(targetId);
    const members = sourceGroup ? [...sourceMembers, targetId] : [targetId, ...sourceMembers];
    const rows = sourceGroup ? [...sourceRows.map((row) => [...row]), [targetId]] : [[targetId, ...sourceMembers]];
    state.widgetLayout.groups.push({
      id,
      name: sourceGroup?.name ?? DEFAULT_WIDGET_GROUP_NAME,
      members: [...new Set(members)],
      rows,
    });
    intent.targetGroupId = id;
  } else {
    return;
  }

  saveWidgetGroupState();
  applyWidgetGroups();
  const wrapper = dashboardGroupElement(intent.targetGroupId);
  if (wrapper && nextLayoutId) {
    const next = layoutWidgets().find((widget) => widget.dataset.layoutId === nextLayoutId);
    if (next) ui.dashboardLayout.insertBefore(wrapper, next);
  }
  saveLayoutOrder();
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
}

function masonrySpanForHeight(height, rowHeight = MASONRY_ROW_HEIGHT, gap = 14) {
  return Math.max(1, Math.ceil((Math.max(0, height) + gap) / (rowHeight + gap)));
}

function updateMasonryLayout() {
  masonryFrame = null;
  ui.dashboardLayout.querySelectorAll(".dashboard-group-row").forEach((row) => {
    const rowStyle = getComputedStyle(row);
    const rowGap = Number.parseFloat(rowStyle.rowGap) || 14;
    [...row.querySelectorAll(":scope > .layout-widget")].forEach((widget) => {
      const height = Math.ceil(widget.getBoundingClientRect().height);
      widget.style.gridRowEnd = `span ${masonrySpanForHeight(height, MASONRY_ROW_HEIGHT, rowGap)}`;
    });
    row.classList.add("masonry-ready");
  });
  const computed = getComputedStyle(ui.dashboardLayout);
  const gap = Number.parseFloat(computed.rowGap) || 14;
  layoutWidgets().forEach((widget) => {
    const height = Math.ceil(widget.getBoundingClientRect().height);
    widget.style.gridRowEnd = `span ${masonrySpanForHeight(height, MASONRY_ROW_HEIGHT, gap)}`;
  });
  ui.dashboardLayout.classList.add("masonry-ready");
}

function scheduleMasonryLayout() {
  if (masonryFrame !== null) cancelAnimationFrame(masonryFrame);
  masonryFrame = requestAnimationFrame(updateMasonryLayout);
}

function saveLayoutOrder() {
  const order = layoutWidgets().map((widget) => widget.dataset.layoutId);
  storedLayoutOrder = order;
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(order));
  } catch (_) {
    // The dashboard still works if browser storage is disabled.
  }
}

function applyLayoutOrder(order) {
  const widgets = new Map(layoutWidgets().map((widget) => [widget.dataset.layoutId, widget]));
  const normalized = [...order, ...defaultLayoutOrder, ...widgets.keys()]
    .filter((id, index, values) => widgets.has(id) && values.indexOf(id) === index);
  normalized.forEach((id) => ui.dashboardLayout.append(widgets.get(id)));
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
}

function restoreLayoutOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) || "[]");
    storedLayoutOrder = Array.isArray(saved) ? saved : [];
    applyLayoutOrder(storedLayoutOrder);
  } catch (_) {
    storedLayoutOrder = [];
    applyLayoutOrder(defaultLayoutOrder);
  }
}

function resetLayoutOrder() {
  try {
    localStorage.removeItem(LAYOUT_STORAGE_KEY);
    localStorage.removeItem(TARGET_LAYOUT_STORAGE_KEY);
    localStorage.removeItem(WIDGET_GROUP_STORAGE_KEY);
  } catch (_) {
    // Ignore storage restrictions and still reset the current page.
  }
  state.widgetLayout = { groups: [] };
  applyWidgetGroups();
  state.targetLayout = { order: [...latestTargets.keys()], groups: [] };
  renderTargetLayout();
  storedLayoutOrder = [...defaultLayoutOrder];
  applyLayoutOrder(defaultLayoutOrder);
}

function moveWidgetWithKeyboard(widget, direction) {
  const groupId = widget.dataset.dashboardGroupId;
  if (groupId) {
    const body = widget.parentElement;
    const members = [...body.querySelectorAll(":scope > .layout-widget")];
    const index = members.indexOf(widget);
    const targetIndex = Math.max(0, Math.min(members.length - 1, index + direction));
    if (targetIndex === index) return;
    const target = members[targetIndex];
    if (direction < 0) body.insertBefore(widget, target);
    else body.insertBefore(target, widget);
    saveDashboardGroupMemberOrder(groupId);
    scheduleMasonryLayout();
    widget.querySelector(":scope > .layout-drag-handle")?.focus();
    return;
  }
  const widgets = layoutWidgets();
  const index = widgets.indexOf(widget);
  const targetIndex = Math.max(0, Math.min(widgets.length - 1, index + direction));
  if (targetIndex === index) return;
  const target = widgets[targetIndex];
  if (direction < 0) ui.dashboardLayout.insertBefore(widget, target);
  else ui.dashboardLayout.insertBefore(target, widget);
  saveLayoutOrder();
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
  widget.querySelector(".layout-drag-handle")?.focus();
}

function clearDropTarget() {
  allDashboardWidgets().forEach((widget) => {
    widget.classList.remove(
      "drop-target",
      "group-merge-target",
      "widget-group-target",
      "widget-inner-drop-target",
      "widget-drop-above",
      "widget-drop-below",
      "widget-drop-left",
      "widget-drop-right",
    );
  });
  currentWidgetDropIntent = null;
}

function targetDropContainers() {
  return [ui.targetGrid, ...ui.dashboardLayout.querySelectorAll(".detached-target-body")];
}

function clearTargetDropMarkers() {
  ui.dashboardLayout.querySelectorAll(".target-card").forEach((card) => card.classList.remove("target-drop-target"));
  targetDropContainers().forEach((container) => container.classList.remove("target-drop-active"));
}

function nearestWidgetAtPoint(x, y, dragged) {
  const candidates = layoutWidgets().filter((widget) => widget !== dragged);
  let nearest = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  candidates.forEach((widget) => {
    const rect = widget.getBoundingClientRect();
    const horizontalDistance = x < rect.left
      ? rect.left - x
      : x > rect.right ? x - rect.right : 0;
    const verticalDistance = y < rect.top
      ? rect.top - y
      : y > rect.bottom ? y - rect.bottom : 0;
    const distance = Math.hypot(horizontalDistance, verticalDistance);
    if (distance < nearestDistance) {
      nearest = widget;
      nearestDistance = distance;
    }
  });
  return nearest;
}

function insertWidgetAtPoint(widget, x, y) {
  const target = nearestWidgetAtPoint(x, y, widget);
  if (!target) {
    ui.dashboardLayout.append(widget);
    return;
  }
  const rect = target.getBoundingClientRect();
  const sameRow = y >= rect.top && y <= rect.bottom;
  const insertBefore = sameRow ? x < rect.left + rect.width / 2 : y < rect.top + rect.height / 2;
  ui.dashboardLayout.insertBefore(widget, insertBefore ? target : target.nextSibling);
}

function detachTarget(id, placement = null) {
  if (!latestTargets.has(id) || targetGroupForTarget(id)) return;
  const group = { id: createTargetGroupId(id), targets: [id] };
  state.targetLayout.groups.push(group);
  saveTargetLayoutState();
  renderTargetLayout();
  const widget = targetGroupElement(group.id);
  if (!widget) return;
  if (placement) insertWidgetAtPoint(widget, placement.x, placement.y);
  else {
    const targetPanel = topLevelWidgetOwner(layoutWidgetById("targets"));
    ui.dashboardLayout.insertBefore(widget, targetPanel?.nextSibling ?? null);
  }
  saveLayoutOrder();
  scheduleMasonryLayout();
}

function splitTargetFromGroup(id, sourceGroupId, placement = null) {
  const sourceGroup = targetGroupById(sourceGroupId) ?? targetGroupForTarget(id);
  if (!sourceGroup || !sourceGroup.targets.includes(id)) return;
  if (sourceGroup.targets.length === 1) {
    const widget = targetGroupElement(sourceGroup.id);
    if (widget && placement) insertWidgetAtPoint(widget, placement.x, placement.y);
    saveLayoutOrder();
    scheduleMasonryLayout();
    return;
  }

  sourceGroup.targets = sourceGroup.targets.filter((targetId) => targetId !== id);
  const group = { id: createTargetGroupId(id), targets: [id] };
  state.targetLayout.groups.push(group);
  saveTargetLayoutState();
  renderTargetLayout();
  const widget = targetGroupElement(group.id);
  if (widget && placement) insertWidgetAtPoint(widget, placement.x, placement.y);
  saveLayoutOrder();
  scheduleMasonryLayout();
}

function moveTargetToGroup(id, sourceGroupId, targetGroupId, beforeId = null) {
  if (!latestTargets.has(id)) return;
  const targetGroup = targetGroupById(targetGroupId);
  if (!targetGroup) return;

  if (sourceGroupId === targetGroupId) {
    const order = targetGroup.targets.filter((targetId) => targetId !== id);
    const insertAt = beforeId && order.includes(beforeId) ? order.indexOf(beforeId) : order.length;
    order.splice(insertAt, 0, id);
    targetGroup.targets = order;
  } else {
    state.targetLayout.groups.forEach((group) => {
      group.targets = group.targets.filter((targetId) => targetId !== id);
    });
    state.targetLayout.groups = state.targetLayout.groups.filter((group) => group.targets.length);
    const destination = targetGroupById(targetGroupId);
    if (!destination) return;
    const insertAt = beforeId && destination.targets.includes(beforeId)
      ? destination.targets.indexOf(beforeId)
      : destination.targets.length;
    destination.targets.splice(insertAt, 0, id);
  }

  saveTargetLayoutState();
  renderTargetLayout();
  saveLayoutOrder();
}

function mergeTargetGroups(sourceGroupId, targetGroupId) {
  if (!sourceGroupId || sourceGroupId === targetGroupId) return;
  const source = targetGroupById(sourceGroupId);
  const target = targetGroupById(targetGroupId);
  if (!source || !target) return;
  target.targets.push(...source.targets.filter((id) => !target.targets.includes(id)));
  state.targetLayout.groups = state.targetLayout.groups.filter((group) => group.id !== sourceGroupId);
  saveTargetLayoutState();
  renderTargetLayout();
  saveLayoutOrder();
}

function attachTarget(id, beforeId = null) {
  if (!latestTargets.has(id)) return;
  state.targetLayout.groups.forEach((group) => {
    group.targets = group.targets.filter((targetId) => targetId !== id);
  });
  state.targetLayout.groups = state.targetLayout.groups.filter((group) => group.targets.length);
  const detached = detachedTargetIds();

  const order = state.targetLayout.order.filter((targetId) => targetId !== id);
  let insertAt = beforeId ? order.indexOf(beforeId) : -1;
  if (insertAt < 0) {
    insertAt = order.findIndex((targetId) => detached.has(targetId));
    if (insertAt < 0) insertAt = order.length;
  }
  order.splice(insertAt, 0, id);
  state.targetLayout.order = order;
  saveTargetLayoutState();
  renderTargetLayout();
  saveLayoutOrder();
  scheduleMasonryLayout();
}

function attachTargetGroup(groupId, beforeId = null) {
  const group = targetGroupById(groupId);
  if (!group) return;
  const movingIds = [...group.targets];
  state.targetLayout.groups = state.targetLayout.groups.filter((candidate) => candidate.id !== groupId);
  const detached = detachedTargetIds();
  const movingSet = new Set(movingIds);
  const order = state.targetLayout.order.filter((id) => !movingSet.has(id));
  let insertAt = beforeId ? order.indexOf(beforeId) : -1;
  if (insertAt < 0) {
    insertAt = order.findIndex((id) => detached.has(id));
    if (insertAt < 0) insertAt = order.length;
  }
  order.splice(insertAt, 0, ...movingIds);
  state.targetLayout.order = order;
  saveTargetLayoutState();
  renderTargetLayout();
  saveLayoutOrder();
  scheduleMasonryLayout();
}

function saveAttachedTargetOrder() {
  const attachedOrder = [...ui.targetGrid.querySelectorAll(":scope > .target-card")]
    .map((card) => card.dataset.targetId);
  const detached = detachedTargetIds();
  const detachedOrder = state.targetLayout.order.filter((id) => detached.has(id));
  state.targetLayout.order = [...attachedOrder, ...detachedOrder];
  saveTargetLayoutState();
}

function saveGroupTargetOrder(groupId) {
  const group = targetGroupById(groupId);
  const widget = targetGroupElement(groupId);
  if (!group || !widget) return;
  const order = [...widget.querySelectorAll(":scope > .detached-target-body > .target-card")]
    .map((card) => card.dataset.targetId)
    .filter((id) => group.targets.includes(id));
  group.targets = [...order, ...group.targets.filter((id) => !order.includes(id))];
  saveTargetLayoutState();
}

function prepareLayoutWidget(widget) {
  if (widget.dataset.layoutDragReady === "true") return;
  widget.dataset.layoutDragReady = "true";

  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "layout-drag-handle";
  handle.textContent = "⠿";
  handle.title = "Перетащить панель";
  handle.setAttribute("aria-label", "Переместить панель; стрелки меняют порядок");
  handle.addEventListener("keydown", (event) => {
    if (!state.layoutEditing) return;
    if (["ArrowLeft", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      moveWidgetWithKeyboard(widget, -1);
    } else if (["ArrowRight", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      moveWidgetWithKeyboard(widget, 1);
    }
  });
  widget.prepend(handle);

  widget.addEventListener("dragstart", (event) => {
    if (event.target.closest(".dashboard-group-name-editor, .dashboard-group-release")) {
      event.preventDefault();
      return;
    }
    if (!state.layoutEditing) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", widget.dataset.layoutId);
    widget.classList.add("dragging");
    activeWidgetDrag = {
      layoutId: widget.dataset.layoutId,
      groupId: widget.classList.contains("dashboard-widget-group")
        ? widget.dataset.widgetGroupId
        : (widget.dataset.dashboardGroupId || null),
      isGroup: widget.classList.contains("dashboard-widget-group"),
    };
    currentWidgetDropIntent = null;
    if (widget.dataset.targetGroupId) {
      activeTargetDrag = { groupId: widget.dataset.targetGroupId, source: "group-widget" };
    }
  });
  widget.addEventListener("dragend", () => {
    widget.classList.remove("dragging");
    clearDropTarget();
    clearTargetDropMarkers();
    ui.targetGrid.classList.remove("target-drop-active", "target-drag-active");
    activeTargetDrag = null;
    activeWidgetDrag = null;
    currentWidgetDropIntent = null;
    saveLayoutOrder();
    scheduleMasonryLayout();
    requestAnimationFrame(drawCharts);
  });
}

function setupTargetGridEditor() {
  ui.targetGrid.addEventListener("dragover", (event) => {
    if (!state.layoutEditing || !activeTargetDrag) return;
    event.preventDefault();
    event.stopPropagation();
    clearTargetDropMarkers();
    ui.targetGrid.classList.add("target-drop-active");

    const target = event.target.closest(".target-card");
    if (!target || target.dataset.targetId === activeTargetDrag.id) {
      if (!target && activeTargetDrag.source === "panel") {
        const dragged = ui.targetGrid.querySelector(`:scope > [data-target-id="${activeTargetDrag.id}"]`);
        if (dragged) ui.targetGrid.append(dragged);
      }
      return;
    }
    target.classList.add("target-drop-target");
    if (activeTargetDrag.source === "panel") {
      const dragged = ui.targetGrid.querySelector(`:scope > [data-target-id="${activeTargetDrag.id}"]`);
      if (!dragged) return;
      const rect = target.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      ui.targetGrid.insertBefore(dragged, before ? target : target.nextSibling);
    }
  });

  ui.targetGrid.addEventListener("drop", (event) => {
    if (!state.layoutEditing || !activeTargetDrag) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target.closest(".target-card");
    let beforeId = null;
    if (target) {
      const rect = target.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      beforeId = before ? target.dataset.targetId : target.nextElementSibling?.dataset.targetId ?? null;
    }
    const drag = activeTargetDrag;
    activeTargetDrag = null;
    if (drag.source === "group-card") {
      attachTarget(drag.id, beforeId);
    } else if (drag.source === "group-widget") {
      attachTargetGroup(drag.groupId, beforeId);
    } else {
      saveAttachedTargetOrder();
    }
    ui.targetGrid.classList.remove("target-drop-active", "target-drag-active");
    clearTargetDropMarkers();
    activeTargetDrag = null;
    scheduleMasonryLayout();
  });
}

function setupDetachedTargetGroupEditor(body) {
  if (!body || body.dataset.targetDropReady === "true") return;
  body.dataset.targetDropReady = "true";

  body.addEventListener("dragover", (event) => {
    if (!state.layoutEditing || !activeTargetDrag) return;
    const groupId = body.closest(".detached-target-widget")?.dataset.targetGroupId;
    if (!groupId) return;
    event.preventDefault();
    event.stopPropagation();
    clearDropTarget();
    clearTargetDropMarkers();
    body.classList.add("target-drop-active");

    if (activeTargetDrag.source === "group-widget") {
      if (activeTargetDrag.groupId !== groupId) body.closest(".detached-target-widget")?.classList.add("group-merge-target");
      return;
    }

    const target = event.target.closest(".target-card");
    if (!target || target.dataset.targetId === activeTargetDrag.id) {
      if (!target && activeTargetDrag.source === "group-card" && activeTargetDrag.groupId === groupId) {
        const dragged = body.querySelector(`:scope > [data-target-id="${activeTargetDrag.id}"]`);
        if (dragged) body.append(dragged);
      }
      return;
    }
    target.classList.add("target-drop-target");
    if (activeTargetDrag.source === "group-card" && activeTargetDrag.groupId === groupId) {
      const dragged = body.querySelector(`:scope > [data-target-id="${activeTargetDrag.id}"]`);
      if (!dragged) return;
      const rect = target.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      body.insertBefore(dragged, before ? target : target.nextSibling);
    }
  });

  body.addEventListener("drop", (event) => {
    if (!state.layoutEditing || !activeTargetDrag) return;
    event.preventDefault();
    event.stopPropagation();
    const groupId = body.closest(".detached-target-widget")?.dataset.targetGroupId;
    if (!groupId) return;
    const target = event.target.closest(".target-card");
    let beforeId = null;
    if (target && target.dataset.targetId !== activeTargetDrag.id) {
      const rect = target.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      beforeId = before ? target.dataset.targetId : target.nextElementSibling?.dataset.targetId ?? null;
    }
    const drag = activeTargetDrag;
    activeTargetDrag = null;
    if (drag.source === "group-widget") {
      mergeTargetGroups(drag.groupId, groupId);
    } else if (drag.source === "group-card" && drag.groupId === groupId) {
      saveGroupTargetOrder(groupId);
    } else {
      moveTargetToGroup(drag.id, drag.groupId, groupId, beforeId);
    }
    clearDropTarget();
    clearTargetDropMarkers();
    scheduleMasonryLayout();
  });
}

function isCentralWidgetDrop(event, widget) {
  const rect = widget.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return true;
  const insetX = Math.min(90, rect.width * 0.22);
  const insetY = Math.min(70, rect.height * 0.22);
  return event.clientX >= rect.left + insetX
    && event.clientX <= rect.right - insetX
    && event.clientY >= rect.top + insetY
    && event.clientY <= rect.bottom - insetY;
}

function insertDashboardWidgetRelative(widget, target, event) {
  const owner = topLevelWidgetOwner(target);
  if (!widget || !owner || widget === owner) return;
  const rect = owner.getBoundingClientRect();
  const before = rect.width <= 0 || rect.height <= 0
    ? true
    : (event.clientY >= rect.top && event.clientY <= rect.bottom
      ? event.clientX < rect.left + rect.width / 2
      : event.clientY < rect.top + rect.height / 2);
  ui.dashboardLayout.insertBefore(widget, before ? owner : owner.nextSibling);
}

function widgetDropPlacement(event, target) {
  if (!target || target.classList.contains("dashboard-widget-group")) {
    return { axis: "vertical", side: "after", targetId: null };
  }
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { axis: "horizontal", side: "before", targetId: target.dataset.layoutId };
  }
  const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  if (y < 0.28) return { axis: "vertical", side: "before", targetId: target.dataset.layoutId };
  if (y > 0.72) return { axis: "vertical", side: "after", targetId: target.dataset.layoutId };
  return { axis: "horizontal", side: x < 0.5 ? "before" : "after", targetId: target.dataset.layoutId };
}

function showWidgetDropPlacement(target, placement) {
  if (!target || !placement) return;
  const suffix = placement.axis === "vertical"
    ? (placement.side === "before" ? "above" : "below")
    : (placement.side === "before" ? "left" : "right");
  target.classList.add("widget-inner-drop-target", `widget-drop-${suffix}`);
}

function moveWidgetWithinDashboardGroup(groupId, layoutId, placement) {
  const group = widgetGroupById(groupId);
  if (!group || !group.members.includes(layoutId)) return;
  const targetId = placement?.targetId;
  if (targetId === layoutId) return;
  removeWidgetGroupMembers(group, new Set([layoutId]));
  group.members.push(layoutId);
  insertRowsIntoWidgetGroup(group, [[layoutId]], placement);
  saveWidgetGroupState();
  applyWidgetGroups();
  saveLayoutOrder();
}

function handleWidgetDragOver(event) {
  if (!state.layoutEditing || !activeWidgetDrag) return false;
  event.preventDefault();
  const dragged = layoutWidgetById(activeWidgetDrag.layoutId);
  if (!dragged) return true;
  clearDropTarget();

  let target = event.target.closest(".layout-widget");
  if (target && (target === dragged || dragged.contains(target))) {
    currentWidgetDropIntent = { type: "noop" };
    return true;
  }
  if (!target) {
    currentWidgetDropIntent = { type: "outside" };
    if (!activeWidgetDrag.groupId && !activeWidgetDrag.isGroup
      && event.clientY > ui.dashboardLayout.getBoundingClientRect().bottom - 30) {
      ui.dashboardLayout.append(dragged);
      scheduleMasonryLayout();
    }
    return true;
  }

  const targetGroupWrapper = target.closest(".dashboard-widget-group");
  const targetGroupId = targetGroupWrapper?.dataset.widgetGroupId ?? null;
  if (targetGroupId) {
    if (!activeWidgetDrag.isGroup && activeWidgetDrag.groupId === targetGroupId) {
      const placement = widgetDropPlacement(event, target);
      showWidgetDropPlacement(target, placement);
      currentWidgetDropIntent = {
        type: "inner-order",
        groupId: targetGroupId,
        layoutId: activeWidgetDrag.layoutId,
        placement,
      };
      return true;
    }

    const onWrapperEdge = target === targetGroupWrapper && !isCentralWidgetDrop(event, targetGroupWrapper);
    if (!onWrapperEdge) {
      targetGroupWrapper.classList.add("widget-group-target");
      const placement = widgetDropPlacement(event, target);
      if (target !== targetGroupWrapper) showWidgetDropPlacement(target, placement);
      currentWidgetDropIntent = {
        type: "group",
        targetGroupId,
        placement,
      };
      return true;
    }
    target = targetGroupWrapper;
  }

  if (isCentralWidgetDrop(event, target)) {
    target.classList.add("widget-group-target");
    currentWidgetDropIntent = { type: "group", targetLayoutId: target.dataset.layoutId };
    return true;
  }

  target.classList.add("drop-target");
  currentWidgetDropIntent = { type: "reorder", targetLayoutId: target.dataset.layoutId };
  if (!activeWidgetDrag.groupId || activeWidgetDrag.isGroup) {
    insertDashboardWidgetRelative(topLevelWidgetOwner(dragged), target, event);
    scheduleMasonryLayout();
  }
  return true;
}

function handleWidgetDrop(event) {
  if (!state.layoutEditing || !activeWidgetDrag) return false;
  event.preventDefault();
  const drag = activeWidgetDrag;
  const intent = currentWidgetDropIntent ?? { type: "outside" };
  activeWidgetDrag = null;
  activeTargetDrag = null;
  currentWidgetDropIntent = null;

  if (intent.type === "group") {
    groupDashboardWidgets(drag, intent);
  } else if (intent.type === "inner-order") {
    moveWidgetWithinDashboardGroup(intent.groupId, intent.layoutId, intent.placement);
  } else if (intent.type === "noop") {
    saveLayoutOrder();
  } else if (intent.type === "reorder") {
    const target = layoutWidgetById(intent.targetLayoutId);
    if (drag.groupId && !drag.isGroup) detachWidgetFromDashboardGroup(drag.layoutId);
    const widget = topLevelWidgetOwner(layoutWidgetById(drag.layoutId));
    if (widget && target) insertDashboardWidgetRelative(widget, target, event);
    saveLayoutOrder();
  } else if (drag.groupId && !drag.isGroup) {
    detachWidgetFromDashboardGroup(drag.layoutId, { x: event.clientX, y: event.clientY });
  } else {
    saveLayoutOrder();
  }

  clearDropTarget();
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
  return true;
}

function setupLayoutEditor() {
  defaultLayoutOrder = layoutWidgets().map((widget) => widget.dataset.layoutId);
  restoreWidgetGroupState();
  applyWidgetGroups();
  restoreLayoutOrder();
  allDashboardWidgets().forEach(prepareLayoutWidget);
  setupTargetGridEditor();

  ui.dashboardLayout.addEventListener("dragover", (event) => {
    if (!state.layoutEditing) return;
    if (activeWidgetDrag && handleWidgetDragOver(event)) return;
    if (["panel", "group-card"].includes(activeTargetDrag?.source)) {
      if (event.target.closest("#targetGrid, .detached-target-body")) return;
      event.preventDefault();
      clearDropTarget();
      const groupTarget = event.target.closest(".detached-target-widget");
      if (groupTarget && groupTarget.dataset.targetGroupId !== activeTargetDrag.groupId) {
        groupTarget.classList.add("group-merge-target");
        return;
      }
      const target = nearestWidgetAtPoint(event.clientX, event.clientY, null);
      if (target && !target.classList.contains("targets-panel")) target.classList.add("drop-target");
      return;
    }
    event.preventDefault();
    const dragged = ui.dashboardLayout.querySelector(".layout-widget.dragging");
    const directTarget = event.target.closest(".layout-widget");
    if (!dragged) return;
    clearDropTarget();
    if (activeTargetDrag?.source === "group-widget"
      && directTarget?.dataset.targetGroupId
      && directTarget.dataset.targetGroupId !== activeTargetDrag.groupId) {
      directTarget.classList.add("group-merge-target");
      return;
    }
    let target = directTarget;
    if (!target || target === dragged) {
      if (!target && event.clientY > ui.dashboardLayout.getBoundingClientRect().bottom - 30) {
        ui.dashboardLayout.append(dragged);
        scheduleMasonryLayout();
        return;
      }
      target = nearestWidgetAtPoint(event.clientX, event.clientY, dragged);
      if (!target) return;
    }

    target.classList.add("drop-target");
    const rect = target.getBoundingClientRect();
    const draggedRect = dragged.getBoundingClientRect();
    const sameRow = Math.abs(rect.top - draggedRect.top) < Math.min(rect.height, draggedRect.height) * 0.45;
    const insertBefore = sameRow
      ? event.clientX < rect.left + rect.width / 2
      : event.clientY < rect.top + rect.height / 2;
    ui.dashboardLayout.insertBefore(dragged, insertBefore ? target : target.nextSibling);
    scheduleMasonryLayout();
  });

  ui.dashboardLayout.addEventListener("drop", (event) => {
    if (!state.layoutEditing) return;
    if (activeWidgetDrag && handleWidgetDrop(event)) return;
    event.preventDefault();
    const drag = activeTargetDrag;
    const groupTarget = event.target.closest(".detached-target-widget")?.dataset.targetGroupId ?? null;
    const targetsPanelTarget = Boolean(event.target.closest(".targets-panel"));
    activeTargetDrag = null;
    if (drag?.source === "panel") {
      if (groupTarget) moveTargetToGroup(drag.id, null, groupTarget);
      else if (!event.target.closest(".targets-panel")) detachTarget(drag.id, { x: event.clientX, y: event.clientY });
      clearDropTarget();
      return;
    }
    if (drag?.source === "group-card") {
      if (groupTarget && groupTarget !== drag.groupId) moveTargetToGroup(drag.id, drag.groupId, groupTarget);
      else if (targetsPanelTarget) attachTarget(drag.id);
      else if (!groupTarget) splitTargetFromGroup(drag.id, drag.groupId, { x: event.clientX, y: event.clientY });
      clearDropTarget();
      return;
    }
    if (drag?.source === "group-widget" && targetsPanelTarget) {
      attachTargetGroup(drag.groupId);
      clearDropTarget();
      return;
    }
    if (drag?.source === "group-widget" && groupTarget && groupTarget !== drag.groupId) {
      mergeTargetGroups(drag.groupId, groupTarget);
      clearDropTarget();
      return;
    }
    clearDropTarget();
    saveLayoutOrder();
    scheduleMasonryLayout();
  });
}

function setLayoutEditing(editing) {
  state.layoutEditing = editing;
  document.body.classList.toggle("layout-editing", editing);
  ui.layoutEditorBar.hidden = !editing;
  ui.layoutButton.classList.toggle("active", editing);
  ui.layoutButton.setAttribute("aria-pressed", String(editing));
  ui.layoutButton.title = editing ? "Завершить редактирование" : "Изменить расположение панелей";
  allDashboardWidgets().forEach((widget) => {
    widget.draggable = editing;
  });
  ui.targetGrid.querySelectorAll(":scope > .target-card").forEach((card) => {
    card.draggable = editing;
  });
  ui.dashboardLayout.querySelectorAll(".detached-target-body > .target-card").forEach((card) => {
    card.draggable = editing;
  });
  clearDropTarget();
  if (!editing) {
    activeWidgetDrag = null;
    currentWidgetDropIntent = null;
  }
  scheduleMasonryLayout();
  requestAnimationFrame(drawCharts);
}

async function saveSettings(event) {
  event.preventDefault();
  ui.settingsError.hidden = true;
  const payload = {
    router_url: ui.routerUrlInput.value.trim(),
    interval_ms: Number(ui.intervalInput.value),
    ping_timeout_ms: Number(ui.timeoutInput.value),
    history_limit: Number(ui.historyLimitInput.value),
  };
  try {
    const result = await fetchJson("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    state.settings = result.settings;
    closeSettings();
    if (!state.paused) requestSnapshot();
  } catch (error) {
    ui.settingsError.textContent = error.message;
    ui.settingsError.hidden = false;
  }
}

async function shutdownApp() {
  const confirmed = window.confirm("Полностью завершить LTE Monitor? Панель перестанет обновляться.");
  if (!confirmed) return;

  state.paused = true;
  clearTimeout(state.timer);
  try {
    await fetchJson("/api/shutdown", { method: "POST" });
  } catch (_) {
    // The local server can disappear before fetch finishes; that is also a
    // successful shutdown from the user's point of view.
  }
  setLiveState("paused", "Остановлено");
  ui.errorTitle.textContent = "LTE Monitor остановлен";
  ui.errorText.textContent = "Теперь эту вкладку можно закрыть. Для нового запуска снова откройте LTE-Monitor.exe.";
  ui.errorBanner.hidden = false;
}

function bindEvents() {
  ui.pauseButton.addEventListener("click", () => setPaused(!state.paused));
  ui.refreshButton.addEventListener("click", requestSnapshot);
  ui.layoutButton.addEventListener("click", () => setLayoutEditing(!state.layoutEditing));
  ui.finishLayoutButton.addEventListener("click", () => setLayoutEditing(false));
  ui.resetLayoutButton.addEventListener("click", resetLayoutOrder);
  ui.settingsButton.addEventListener("click", openSettings);
  ui.exitButton.addEventListener("click", shutdownApp);
  ui.closeSettings.addEventListener("click", closeSettings);
  ui.cancelSettings.addEventListener("click", closeSettings);
  ui.settingsForm.addEventListener("submit", saveSettings);
  ui.settingsDialog.addEventListener("click", (event) => {
    if (event.target === ui.settingsDialog) closeSettings();
  });
  setupChartTooltip(ui.speedChart, ui.speedTooltip);
  setupChartTooltip(ui.latencyChart, ui.latencyTooltip);

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      scheduleMasonryLayout();
      drawCharts();
    }, 120);
  });
}

async function initialize() {
  restoreTargetLayoutState();
  setupLayoutEditor();
  if ("ResizeObserver" in window) {
    masonryObserver = new ResizeObserver(scheduleMasonryLayout);
    layoutWidgets().forEach((widget) => masonryObserver.observe(widget));
  }
  scheduleMasonryLayout();
  bindEvents();
  try {
    const [settingsResponse, historyResponse] = await Promise.all([
      fetchJson("/api/settings"),
      fetchJson("/api/history"),
    ]);
    state.settings = settingsResponse.settings;
    state.samples = (historyResponse.history ?? []).slice(-state.settings.history_limit);
    if (state.samples.length) renderSample(state.samples.at(-1));
    else drawCharts();
  } catch (error) {
    ui.errorText.textContent = error.message;
    ui.errorBanner.hidden = false;
  }
  requestSnapshot();
}

initialize();
