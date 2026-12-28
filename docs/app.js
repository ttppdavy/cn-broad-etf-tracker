(() => {
  "use strict";

  const state = {
    meta: null,
    latest: null,
    summary: null,
    yearCache: {},
    etfCache: {},
    etfMap: {},

    // Main chart state
    mainSeries: "core",
    mainRange: "250",
    showHs300: true,

    // Tab 1 daily table state
    selectedDate: null,
    currentDayRows: [],
    filterIndex: "ALL",
    filterExchange: "ALL",
    searchQuery: "",
    sortKey: "inflow_1d",
    sortDir: "desc",

    // Tab 2 single ETF state
    singleCode: "510300",
    singleRange: "all",
    singleStartDate: "",
    singleEndDate: "",
    singlePage: 1,
    singlePageSize: 50,

    // Tab 3 history table state
    historyYear: "ALL",
    historySort: "date_desc",
    historyPage: 1,
    historyPageSize: 50,
  };

  let mainChart = null;
  let singleFlowChart = null;
  let singleShareChart = null;

  // Helpers
  const $ = (id) => document.getElementById(id);

  function fmtNum(v, digits = 2, signed = false) {
    if (v === null || v === undefined || Number.isNaN(v)) return "--";
    const num = Number(v);
    const absStr = Math.abs(num).toLocaleString("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    if (signed) {
      if (num > 0) return `+${absStr}`;
      if (num < 0) return `-${absStr}`;
      return absStr;
    }
    return num < 0 ? `-${absStr}` : absStr;
  }

  function clsSign(v) {
    if (v === null || v === undefined || Number.isNaN(v) || Number(v) === 0) return "zero";
    return Number(v) > 0 ? "pos" : "neg";
  }

  function downloadCsv(filename, headers, rows) {
    const escapeCell = (val) => {
      if (val === null || val === undefined) return "";
      const s = String(val);
      if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const lines = [headers.map(escapeCell).join(",")];
    for (const r of rows) {
      lines.push(r.map(escapeCell).join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function fetchJson(path) {
    const resp = await fetch(path, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`加载失败 (${resp.status}): ${path}`);
    return resp.json();
  }

  async function loadYearArchive(year) {
    if (!state.yearCache[year]) {
      state.yearCache[year] = await fetchJson(`data/by_year/${year}.json`);
    }
    return state.yearCache[year];
  }

  async function loadSingleEtf(code) {
    if (!state.etfCache[code]) {
      state.etfCache[code] = await fetchJson(`data/etf/${code}.json`);
    }
    return state.etfCache[code];
  }

  // Render Top KPIs & Index Cards
  function renderHeaderAndKpis() {
    const { meta, latest } = state;
    $("statusPill").textContent = `最新交易日 ${latest.latest_date} · 更新于 ${latest.updated_at_cst}`;
    $("footerSpan").textContent = `${meta.first_date} 至 ${meta.latest_date}（共 ${meta.total_trading_days} 个交易日，覆盖 ${meta.etf_count} 只宽基 ETF）`;
    $("kpiLatestDate").textContent = latest.latest_date;
    $("kpiSpanDays").textContent = `${meta.total_trading_days} 个交易日`;

    const kc = latest.kpi_core;
    $("kpiCore1d").className = `kpi-value ${clsSign(kc.inflow_1d)}`;
    $("kpiCore1d").textContent = `${fmtNum(kc.inflow_1d, 2, true)} 亿元`;
    $("kpiCoreSub").textContent = `近5日 ${fmtNum(kc.inflow_5d, 1, true)}亿 · 近20日 ${fmtNum(kc.inflow_20d, 1, true)}亿 · 规模 ${fmtNum(kc.aum_yi, 0)}亿`;

    const ka = latest.kpi_all;
    $("kpiAll1d").className = `kpi-value ${clsSign(ka.inflow_1d)}`;
    $("kpiAll1d").textContent = `${fmtNum(ka.inflow_1d, 2, true)} 亿元`;
    $("kpiAllSub").textContent = `近5日 ${fmtNum(ka.inflow_5d, 1, true)}亿 · 近20日 ${fmtNum(ka.inflow_20d, 1, true)}亿 · 规模 ${fmtNum(ka.aum_yi, 0)}亿`;

    const k300 = latest.index_kpis.find((x) => x.index === "沪深300") || latest.index_kpis[0];
    $("kpi3001d").className = `kpi-value ${clsSign(k300.inflow_1d)}`;
    $("kpi3001d").textContent = `${fmtNum(k300.inflow_1d, 2, true)} 亿元`;
    $("kpi300Sub").textContent = `近5日 ${fmtNum(k300.inflow_5d, 1, true)}亿 · 2020至今 ${fmtNum(k300.inflow_2020, 0, true)}亿 · 规模 ${fmtNum(k300.aum_yi, 0)}亿`;

    $("kpiCoreCum").className = `kpi-value ${clsSign(kc.inflow_2020)}`;
    $("kpiCoreCum").textContent = `${fmtNum(kc.inflow_2020, 1, true)} 亿元`;
    $("kpiCumSub").textContent = `全宽基累计 ${fmtNum(ka.inflow_2020, 0, true)}亿 · 核心池年初至今 ${fmtNum(kc.inflow_ytd, 1, true)}亿`;

    // Index family cards
    const idxWrap = $("indexCards");
    idxWrap.innerHTML = latest.index_kpis
      .map(
        (item) => `
      <div class="idx-card" data-idx="${item.index}">
        <div class="idx-card-top">
          <span>${item.index}</span>
          <span class="idx-card-aum">${fmtNum(item.aum_yi, 0)}亿</span>
        </div>
        <div class="idx-card-val ${clsSign(item.inflow_1d)}">${fmtNum(item.inflow_1d, 2, true)} 亿</div>
        <div class="idx-card-sub">5日 ${fmtNum(item.inflow_5d, 1, true)} · 20日 ${fmtNum(item.inflow_20d, 1, true)}</div>
      </div>`
      )
      .join("");

    idxWrap.querySelectorAll(".idx-card").forEach((el) => {
      el.addEventListener("click", () => {
        const idx = el.getAttribute("data-idx");
        state.mainSeries = idx;
        $("chartSeriesSelect").value = idx;
        renderMainChart();
        state.filterIndex = idx;
        renderIndexPills();
        renderDailyTable();
      });
    });

    // Populate main chart series selector
    const sel = $("chartSeriesSelect");
    for (const idx of meta.index_families) {
      const opt = document.createElement("option");
      opt.value = idx;
      opt.textContent = `${idx} 宽基汇总`;
      sel.appendChild(opt);
    }

    // Populate date selector (reverse chronological)
    const dSel = $("dateSelect");
    dSel.innerHTML = meta.all_dates_desc
      .map((d) => `<option value="${d}">${d}</option>`)
      .join("");
    dSel.value = latest.latest_date;

    // Populate single ETF selector
    const sSel = $("singleEtfSelect");
    sSel.innerHTML = meta.etfs
      .map(
        (e) =>
          `<option value="${e.code}">${e.core ? "★ " : ""}${e.code} ${e.name}（${e.index} · ${fmtNum(e.latest_aum, 0)}亿）</option>`
      )
      .join("");
    sSel.value = state.singleCode;

    // Populate history year selector
    const ySel = $("historyYearSelect");
    for (const yr of meta.years) {
      const opt = document.createElement("option");
      opt.value = yr;
      opt.textContent = `${yr} 年`;
      ySel.appendChild(opt);
    }
  }

  // Main Chart
  function renderMainChart() {
    if (!mainChart) {
      mainChart = echarts.init($("mainChart"));
      mainChart.on("click", (params) => {
        if (params && params.name && /^\d{4}-\d{2}-\d{2}$/.test(params.name)) {
          selectHistoricalDate(params.name);
          activateTab("tabDaily");
          $("tabDaily").scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      window.addEventListener("resize", () => mainChart && mainChart.resize());
    }

    const { summary } = state;
    const allDates = summary.dates;
    let inflowArr, cumArr, titleLabel;
    if (state.mainSeries === "core") {
      inflowArr = summary.core_inflow;
      cumArr = summary.core_cum;
      titleLabel = "★ 国家队核心池（17只）每日净流入与累计走势";
    } else if (state.mainSeries === "all") {
      inflowArr = summary.all_inflow;
      cumArr = summary.all_cum;
      titleLabel = "全部主要宽基（77只）每日净流入与累计走势";
    } else {
      const obj = summary.by_index[state.mainSeries];
      inflowArr = obj.inflow;
      cumArr = obj.cum;
      titleLabel = `${state.mainSeries} 宽基每日净流入与累计走势`;
    }
    $("mainChartTitle").textContent = titleLabel;

    let startIdx = 0;
    if (state.mainRange !== "all") {
      const n = Number(state.mainRange);
      startIdx = Math.max(0, allDates.length - n);
    }

    const dates = allDates.slice(startIdx);
    const inflows = inflowArr.slice(startIdx);
    // Re-base cumulative inflow to visible window start? Actually showing true cumulative since 2020 is clearer!
    const cums = cumArr.slice(startIdx);
    const hs300 = summary.hs300_nav.slice(startIdx);

    const series = [
      {
        name: "单日净流入(亿)",
        type: "bar",
        yAxisIndex: 0,
        data: inflows.map((v) => ({
          value: v,
          itemStyle: { color: v >= 0 ? "#d92d20" : "#099250" },
        })),
        barMaxWidth: 12,
      },
      {
        name: "2020至今累计净流入(亿)",
        type: "line",
        yAxisIndex: 1,
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 2, color: "#1d4ed8" },
        itemStyle: { color: "#1d4ed8" },
        data: cums,
      },
    ];

    const yAxes = [
      {
        type: "value",
        name: "单日(亿)",
        nameTextStyle: { color: "#64748b", fontSize: 11 },
        splitLine: { lineStyle: { color: "#f1f5f9" } },
        axisLabel: { color: "#64748b", fontSize: 11 },
      },
      {
        type: "value",
        name: "累计(亿)",
        position: "right",
        nameTextStyle: { color: "#1d4ed8", fontSize: 11 },
        splitLine: { show: false },
        axisLabel: { color: "#1d4ed8", fontSize: 11 },
      },
    ];

    if (state.showHs300) {
      yAxes.push({
        type: "value",
        name: "510300净值",
        position: "right",
        offset: 56,
        scale: true,
        nameTextStyle: { color: "#d97706", fontSize: 11 },
        splitLine: { show: false },
        axisLabel: { color: "#d97706", fontSize: 11 },
      });
      series.push({
        name: "沪深300ETF(510300)净值",
        type: "line",
        yAxisIndex: 2,
        showSymbol: false,
        lineStyle: { width: 1.6, type: "dashed", color: "#d97706" },
        itemStyle: { color: "#d97706" },
        data: hs300,
      });
    }

    mainChart.setOption(
      {
        animationDuration: 300,
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "cross" },
          backgroundColor: "rgba(15, 23, 42, 0.94)",
          borderWidth: 0,
          textStyle: { color: "#f8fafc", fontSize: 12 },
          formatter: (params) => {
            if (!params || !params.length) return "";
            const d = params[0].axisValue;
            let html = `<div style="font-weight:700;margin-bottom:5px">${d}</div>`;
            for (const p of params) {
              const v = p.value;
              const isFlow = p.seriesName.includes("净流入");
              const unit = isFlow ? " 亿元" : "";
              const signed = p.seriesName.includes("单日");
              const formatted = v == null ? "--" : fmtNum(v, isFlow ? 2 : 4, signed);
              html += `<div style="display:flex;justify-content:space-between;gap:16px"><span>${p.marker}${p.seriesName}</span><strong>${formatted}${unit}</strong></div>`;
            }
            html += `<div style="margin-top:5px;font-size:11px;color:#94a3b8">点击柱条可查看该日全部 ETF 明细</div>`;
            return html;
          },
        },
        legend: {
          top: 2,
          left: "center",
          type: "scroll",
          textStyle: { fontSize: 12, color: "#475569" },
        },
        grid: {
          top: 58,
          left: 58,
          right: state.showHs300 ? 124 : 68,
          bottom: 58,
        },
        xAxis: {
          type: "category",
          data: dates,
          axisLine: { lineStyle: { color: "#cbd5e1" } },
          axisLabel: { color: "#64748b", fontSize: 11 },
        },
        yAxis: yAxes,
        dataZoom: [
          { type: "inside", start: 0, end: 100 },
          { type: "slider", height: 22, bottom: 10, start: 0, end: 100 },
        ],
        series,
      },
      true
    );
  }

  // Tab 1: Cross-sectional table for any selected date
  function renderIndexPills() {
    const wrap = $("indexFilterPills");
    const dayRows = state.currentDayRows.length ? state.currentDayRows : (state.latest ? state.latest.rows : []);
    const coreCnt = dayRows.filter((r) => r.core).length;
    const items = [
      { key: "ALL", label: `全部宽基 (${dayRows.length})` },
      { key: "CORE", label: `★ 国家队核心池 (${coreCnt})` },
      ...state.meta.index_families.map((idx) => ({ key: idx, label: idx })),
    ];
    wrap.innerHTML = items
      .map(
        (it) =>
          `<button class="pill ${state.filterIndex === it.key ? "active" : ""}" data-key="${it.key}">${it.label}</button>`
      )
      .join("");
    wrap.querySelectorAll(".pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filterIndex = btn.getAttribute("data-key");
        renderIndexPills();
        renderDailyTable();
      });
    });
  }

  async function selectHistoricalDate(dateStr) {
    state.selectedDate = dateStr;
    $("dateSelect").value = dateStr;

    const isLatest = dateStr === state.latest.latest_date;
    document.querySelectorAll(".col-latest-only").forEach((el) => {
      el.classList.toggle("hidden-col", !isLatest);
    });

    if (isLatest) {
      state.currentDayRows = state.latest.rows.slice();
    } else {
      const yr = dateStr.slice(0, 4);
      const yrMap = await loadYearArchive(yr);
      const rawRows = yrMap[dateStr] || [];
      state.currentDayRows = rawRows.map((arr) => {
        const [code, nav, ret_pct, shares_wan, share_chg_wan, aum_yi, inflow_1d] = arr;
        const m = state.etfMap[code] || { name: code, exchange: "", index: "", core: false };
        return {
          code,
          name: m.name,
          exchange: m.exchange,
          index: m.index,
          core: m.core,
          date: dateStr,
          nav,
          ret_pct,
          shares_wan,
          share_chg_wan,
          aum_yi,
          inflow_1d,
          inflow_5d: null,
          inflow_20d: null,
          inflow_ytd: null,
          inflow_2020: null,
        };
      });
    }
    renderIndexPills();
    renderDailyTable();
  }

  function getFilteredDailyRows() {
    const q = state.searchQuery.trim().toLowerCase();
    let rows = state.currentDayRows.filter((r) => {
      if (state.filterIndex === "CORE" && !r.core) return false;
      if (state.filterIndex !== "ALL" && state.filterIndex !== "CORE" && r.index !== state.filterIndex) {
        return false;
      }
      if (state.filterExchange !== "ALL" && r.exchange !== state.filterExchange) return false;
      if (q && !r.code.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q) && !r.index.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const k = state.sortKey;
    const dir = state.sortDir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const av = a[k];
      const bv = b[k];
      if (typeof av === "string" || typeof bv === "string") {
        return String(av || "").localeCompare(String(bv || ""), "zh-CN") * dir;
      }
      const an = av === null || av === undefined ? -1e18 : Number(av);
      const bn = bv === null || bv === undefined ? -1e18 : Number(bv);
      return (an - bn) * dir;
    });
    return rows;
  }

  function renderDailyTable() {
    const isLatest = state.selectedDate === state.latest.latest_date;
    const rows = getFilteredDailyRows();

    // Banner summary for filtered selection on selectedDate
    const sumInflow = rows.reduce((acc, r) => acc + (Number(r.inflow_1d) || 0), 0);
    const sumAum = rows.reduce((acc, r) => acc + (Number(r.aum_yi) || 0), 0);
    const posCnt = rows.filter((r) => r.inflow_1d > 0.005).length;
    const negCnt = rows.filter((r) => r.inflow_1d < -0.005).length;
    $("daySummaryBanner").innerHTML = `
      <span><strong>${state.selectedDate}</strong> ${isLatest ? '<span class="badge-core">最新交易日</span>' : '<span class="badge-ex">历史回溯</span>'}</span>
      <span>当前筛选 <strong>${rows.length}</strong> 只 ETF</span>
      <span>合计净流入：<strong class="${clsSign(sumInflow)}">${fmtNum(sumInflow, 2, true)} 亿元</strong></span>
      <span>合计规模：<strong>${fmtNum(sumAum, 1)} 亿元</strong></span>
      <span class="muted">净流入 ${posCnt} 只 / 净流出 ${negCnt} 只</span>
    `;

    // Update sort header indicators
    document.querySelectorAll("#dailyTable thead th[data-sort]").forEach((th) => {
      th.classList.remove("sort-asc", "sort-desc");
      if (th.getAttribute("data-sort") === state.sortKey) {
        th.classList.add(state.sortDir === "asc" ? "sort-asc" : "sort-desc");
      }
    });

    const maxAbsInflow = Math.max(1, ...rows.map((r) => Math.abs(Number(r.inflow_1d) || 0)));

    const tbody = $("dailyTableBody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="13" class="center muted" style="padding:28px">该日期或筛选条件下暂无已上市的宽基 ETF 数据</td></tr>`;
      return;
    }

    tbody.innerHTML = rows
      .map((r) => {
        const pct = Math.min(100, (Math.abs(Number(r.inflow_1d) || 0) / maxAbsInflow) * 92);
        const barCls = r.inflow_1d >= 0 ? "pos-bar" : "neg-bar";
        const latestCols = isLatest
          ? `
          <td class="num ${clsSign(r.inflow_5d)}">${fmtNum(r.inflow_5d, 2, true)}</td>
          <td class="num ${clsSign(r.inflow_20d)}">${fmtNum(r.inflow_20d, 2, true)}</td>
          <td class="num ${clsSign(r.inflow_ytd)}">${fmtNum(r.inflow_ytd, 2, true)}</td>
          <td class="num ${clsSign(r.inflow_2020)}">${fmtNum(r.inflow_2020, 2, true)}</td>`
          : `
          <td class="num col-latest-only hidden-col"></td>
          <td class="num col-latest-only hidden-col"></td>
          <td class="num col-latest-only hidden-col"></td>
          <td class="num col-latest-only hidden-col"></td>`;

        return `
        <tr class="clickable-row" data-code="${r.code}">
          <td>
            <div class="etf-cell">
              <span class="etf-code">${r.code}</span>
              <span class="etf-name">${r.name}</span>
              ${r.core ? '<span class="badge-core">★核心</span>' : ""}
              <span class="badge-ex">${r.exchange}</span>
            </div>
          </td>
          <td>${r.index}</td>
          <td class="num">${fmtNum(r.nav, 4)}</td>
          <td class="num ${clsSign(r.ret_pct)}">${r.ret_pct == null ? "--" : fmtNum(r.ret_pct, 2, true) + "%"}</td>
          <td class="num">${fmtNum(r.shares_wan, 0)}</td>
          <td class="num ${clsSign(r.share_chg_wan)}">${fmtNum(r.share_chg_wan, 0, true)}</td>
          <td class="num flow-bar-cell">
            <div class="flow-bar ${barCls}" style="width:${pct.toFixed(1)}%"></div>
            <span class="flow-val ${clsSign(r.inflow_1d)}">${fmtNum(r.inflow_1d, 2, true)}</span>
          </td>
          <td class="num">${fmtNum(r.aum_yi, 2)}</td>
          ${latestCols}
          <td class="center"><button class="link-btn" data-open-etf="${r.code}">走势</button></td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-code]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const code = tr.getAttribute("data-code");
        openSingleEtf(code);
      });
    });
  }

  // Tab 2: Single ETF Deep Dive
  async function openSingleEtf(code) {
    state.singleCode = code;
    $("singleEtfSelect").value = code;
    state.singlePage = 1;
    activateTab("tabSingle");
    await renderSingleEtfView();
    $("tabSingle").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function renderSingleEtfView() {
    const etf = await loadSingleEtf(state.singleCode);
    const n = etf.d.length;
    const latestIdx = n - 1;

    // Set default date inputs if empty or out of bounds
    if (!state.singleStartDate || state.singleStartDate < etf.d[0] || state.singleStartDate > etf.d[latestIdx]) {
      state.singleStartDate = etf.d[0];
    }
    if (!state.singleEndDate || state.singleEndDate > etf.d[latestIdx] || state.singleEndDate < etf.d[0]) {
      state.singleEndDate = etf.d[latestIdx];
    }
    $("singleStartDate").value = state.singleStartDate;
    $("singleEndDate").value = state.singleEndDate;

    // KPIs
    const sum5 = etf.f.slice(-5).reduce((a, b) => a + b, 0);
    const sum20 = etf.f.slice(-20).reduce((a, b) => a + b, 0);
    $("singleKpis").innerHTML = `
      <div class="mini-kpi"><div class="lbl">${etf.code} · ${etf.name}</div><div class="val">${etf.index} ${etf.core ? "★核心" : ""}</div></div>
      <div class="mini-kpi"><div class="lbl">最新规模 (${etf.d[latestIdx]})</div><div class="val">${fmtNum(etf.a[latestIdx], 2)} 亿</div></div>
      <div class="mini-kpi"><div class="lbl">最新总份额</div><div class="val">${fmtNum(etf.s[latestIdx] / 10000, 2)} 亿份</div></div>
      <div class="mini-kpi"><div class="lbl">最新净值</div><div class="val">${fmtNum(etf.n[latestIdx], 4)}</div></div>
      <div class="mini-kpi"><div class="lbl">单日 / 5日 / 20日净流入</div><div class="val ${clsSign(etf.f[latestIdx])}">${fmtNum(etf.f[latestIdx], 2, true)}亿 <span style="font-size:12px;font-weight:500;color:#64748b">(${fmtNum(sum5, 1, true)} / ${fmtNum(sum20, 1, true)})</span></div></div>
      <div class="mini-kpi"><div class="lbl">2020至今累计净流入 (${etf.d[0]}起)</div><div class="val ${clsSign(etf.c[latestIdx])}">${fmtNum(etf.c[latestIdx], 2, true)} 亿</div></div>
    `;

    // Charts range slice
    let sIdx = 0;
    if (state.singleRange !== "all") {
      sIdx = Math.max(0, n - Number(state.singleRange));
    }
    const dSlice = etf.d.slice(sIdx);
    const fSlice = etf.f.slice(sIdx);
    const cSlice = etf.c.slice(sIdx);
    const nSlice = etf.n.slice(sIdx);
    const sYiSlice = etf.s.slice(sIdx).map((x) => Number((x / 10000).toFixed(3)));
    const aSlice = etf.a.slice(sIdx);

    if (!singleFlowChart) {
      singleFlowChart = echarts.init($("singleFlowChart"));
      window.addEventListener("resize", () => singleFlowChart && singleFlowChart.resize());
    }
    if (!singleShareChart) {
      singleShareChart = echarts.init($("singleShareChart"));
      window.addEventListener("resize", () => singleShareChart && singleShareChart.resize());
    }

    singleFlowChart.setOption(
      {
        animationDuration: 250,
        tooltip: { trigger: "axis", axisPointer: { type: "cross" } },
        legend: { top: 2, left: "center", type: "scroll", textStyle: { fontSize: 11.5 } },
        grid: { top: 56, left: 52, right: 114, bottom: 52 },
        xAxis: { type: "category", data: dSlice, axisLabel: { fontSize: 11 } },
        yAxis: [
          { type: "value", name: "单日(亿)", axisLabel: { fontSize: 11 }, splitLine: { lineStyle: { color: "#f1f5f9" } } },
          { type: "value", name: "累计(亿)", position: "right", axisLabel: { fontSize: 11, color: "#1d4ed8" }, splitLine: { show: false } },
          { type: "value", name: "净值", position: "right", offset: 54, scale: true, axisLabel: { fontSize: 11, color: "#d97706" }, splitLine: { show: false } },
        ],
        dataZoom: [
          { type: "inside" },
          { type: "slider", height: 20, bottom: 8 },
        ],
        series: [
          {
            name: "单日净流入(亿)",
            type: "bar",
            yAxisIndex: 0,
            itemStyle: { color: "#d92d20" },
            data: fSlice.map((v) => ({ value: v, itemStyle: { color: v >= 0 ? "#d92d20" : "#099250" } })),
            barMaxWidth: 10,
          },
          {
            name: "累计净流入(亿)",
            type: "line",
            yAxisIndex: 1,
            showSymbol: false,
            lineStyle: { width: 1.8, color: "#1d4ed8" },
            itemStyle: { color: "#1d4ed8" },
            data: cSlice,
          },
          {
            name: "单位净值",
            type: "line",
            yAxisIndex: 2,
            showSymbol: false,
            lineStyle: { width: 1.5, type: "dashed", color: "#d97706" },
            itemStyle: { color: "#d97706" },
            data: nSlice,
          },
        ],
      },
      true
    );

    singleShareChart.setOption(
      {
        animationDuration: 250,
        tooltip: { trigger: "axis", axisPointer: { type: "cross" } },
        legend: { top: 2, left: "center", type: "scroll", textStyle: { fontSize: 11.5 } },
        grid: { top: 56, left: 54, right: 56, bottom: 52 },
        xAxis: { type: "category", data: dSlice, axisLabel: { fontSize: 11 } },
        yAxis: [
          { type: "value", name: "总份额(亿份)", axisLabel: { fontSize: 11 }, splitLine: { lineStyle: { color: "#f1f5f9" } } },
          { type: "value", name: "规模(亿元)", position: "right", axisLabel: { fontSize: 11, color: "#0f766e" }, splitLine: { show: false } },
        ],
        dataZoom: [
          { type: "inside" },
          { type: "slider", height: 20, bottom: 8 },
        ],
        series: [
          {
            name: "总份额(亿份)",
            type: "line",
            yAxisIndex: 0,
            showSymbol: false,
            areaStyle: { color: "rgba(29, 78, 216, 0.10)" },
            lineStyle: { width: 2, color: "#1d4ed8" },
            data: sYiSlice,
          },
          {
            name: "基金规模(亿元)",
            type: "line",
            yAxisIndex: 1,
            showSymbol: false,
            lineStyle: { width: 1.8, color: "#0f766e" },
            data: aSlice,
          },
        ],
      },
      true
    );

    setTimeout(() => {
      singleFlowChart && singleFlowChart.resize();
      singleShareChart && singleShareChart.resize();
    }, 50);

    renderSingleEtfTable(etf);
  }

  function renderSingleEtfTable(etf) {
    // Reverse chronological filtered by date range
    const indices = [];
    for (let i = etf.d.length - 1; i >= 0; i--) {
      const d = etf.d[i];
      if (state.singleStartDate && d < state.singleStartDate) continue;
      if (state.singleEndDate && d > state.singleEndDate) continue;
      indices.push(i);
    }

    const total = indices.length;
    const totalPages = Math.max(1, Math.ceil(total / state.singlePageSize));
    if (state.singlePage > totalPages) state.singlePage = totalPages;

    const start = (state.singlePage - 1) * state.singlePageSize;
    const pageIndices = indices.slice(start, start + state.singlePageSize);

    $("singlePagination").innerHTML = `
      <span>共 ${total} 条</span>
      <button class="btn btn-sm btn-outline" id="spPrev" ${state.singlePage <= 1 ? "disabled" : ""}>上一页</button>
      <span>${state.singlePage} / ${totalPages}</span>
      <button class="btn btn-sm btn-outline" id="spNext" ${state.singlePage >= totalPages ? "disabled" : ""}>下一页</button>
    `;
    $("spPrev")?.addEventListener("click", () => {
      state.singlePage = Math.max(1, state.singlePage - 1);
      renderSingleEtfTable(etf);
    });
    $("spNext")?.addEventListener("click", () => {
      state.singlePage = Math.min(totalPages, state.singlePage + 1);
      renderSingleEtfTable(etf);
    });

    $("singleTableBody").innerHTML = pageIndices
      .map(
        (i) => `
      <tr>
        <td><strong>${etf.d[i]}</strong></td>
        <td class="num">${fmtNum(etf.n[i], 4)}</td>
        <td class="num ${clsSign(etf.r[i])}">${etf.r[i] == null ? "--" : fmtNum(etf.r[i], 2, true) + "%"}</td>
        <td class="num">${fmtNum(etf.s[i], 2)}</td>
        <td class="num ${clsSign(etf.sc[i])}">${fmtNum(etf.sc[i], 2, true)}</td>
        <td class="num ${clsSign(etf.f[i])}">${fmtNum(etf.f[i], 3, true)}</td>
        <td class="num ${clsSign(etf.c[i])}">${fmtNum(etf.c[i], 2, true)}</td>
        <td class="num">${fmtNum(etf.a[i], 2)}</td>
      </tr>`
      )
      .join("");
  }

  // Tab 3: Reverse-chronological daily aggregate history
  function getHistoryRows() {
    const s = state.summary;
    const rows = [];
    for (let i = 0; i < s.dates.length; i++) {
      const d = s.dates[i];
      if (state.historyYear !== "ALL" && !d.startsWith(state.historyYear)) continue;
      rows.push({
        date: d,
        core: s.core_inflow[i],
        all: s.all_inflow[i],
        hs300: s.by_index["沪深300"]?.inflow[i] ?? 0,
        sz50: s.by_index["上证50"]?.inflow[i] ?? 0,
        zz500: s.by_index["中证500"]?.inflow[i] ?? 0,
        zz1000: s.by_index["中证1000"]?.inflow[i] ?? 0,
        a500: s.by_index["中证A500"]?.inflow[i] ?? 0,
        cyb: s.by_index["创业板"]?.inflow[i] ?? 0,
        kcb: s.by_index["科创板"]?.inflow[i] ?? 0,
        hs300_nav: s.hs300_nav[i],
        all_aum: s.all_aum[i],
      });
    }
    switch (state.historySort) {
      case "date_desc": rows.sort((a, b) => b.date.localeCompare(a.date)); break;
      case "date_asc": rows.sort((a, b) => a.date.localeCompare(b.date)); break;
      case "core_desc": rows.sort((a, b) => b.core - a.core); break;
      case "core_asc": rows.sort((a, b) => a.core - b.core); break;
      case "all_desc": rows.sort((a, b) => b.all - a.all); break;
      case "all_asc": rows.sort((a, b) => a.all - b.all); break;
    }
    return rows;
  }

  function renderHistoryTable() {
    const rows = getHistoryRows();
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / state.historyPageSize));
    if (state.historyPage > totalPages) state.historyPage = totalPages;
    const start = (state.historyPage - 1) * state.historyPageSize;
    const slice = rows.slice(start, start + state.historyPageSize);

    $("historyPagination").innerHTML = `
      <span>共 ${total} 交易日</span>
      <button class="btn btn-sm btn-outline" id="hpPrev" ${state.historyPage <= 1 ? "disabled" : ""}>上一页</button>
      <span>${state.historyPage} / ${totalPages}</span>
      <button class="btn btn-sm btn-outline" id="hpNext" ${state.historyPage >= totalPages ? "disabled" : ""}>下一页</button>
    `;
    $("hpPrev")?.addEventListener("click", () => {
      state.historyPage = Math.max(1, state.historyPage - 1);
      renderHistoryTable();
    });
    $("hpNext")?.addEventListener("click", () => {
      state.historyPage = Math.min(totalPages, state.historyPage + 1);
      renderHistoryTable();
    });

    $("historyTableBody").innerHTML = slice
      .map(
        (r) => `
      <tr class="clickable-row" data-hdate="${r.date}" title="点击查看该日全部宽基 ETF 明细">
        <td><strong class="etf-code">${r.date}</strong></td>
        <td class="num ${clsSign(r.core)}">${fmtNum(r.core, 2, true)}</td>
        <td class="num ${clsSign(r.all)}">${fmtNum(r.all, 2, true)}</td>
        <td class="num ${clsSign(r.hs300)}">${fmtNum(r.hs300, 2, true)}</td>
        <td class="num ${clsSign(r.sz50)}">${fmtNum(r.sz50, 2, true)}</td>
        <td class="num ${clsSign(r.zz500)}">${fmtNum(r.zz500, 2, true)}</td>
        <td class="num ${clsSign(r.zz1000)}">${fmtNum(r.zz1000, 2, true)}</td>
        <td class="num ${clsSign(r.a500)}">${fmtNum(r.a500, 2, true)}</td>
        <td class="num ${clsSign(r.cyb)}">${fmtNum(r.cyb, 2, true)}</td>
        <td class="num ${clsSign(r.kcb)}">${fmtNum(r.kcb, 2, true)}</td>
        <td class="num">${fmtNum(r.hs300_nav, 4)}</td>
        <td class="num">${fmtNum(r.all_aum, 1)}</td>
      </tr>`
      )
      .join("");

    $("historyTableBody").querySelectorAll("tr[data-hdate]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const d = tr.getAttribute("data-hdate");
        selectHistoricalDate(d);
        activateTab("tabDaily");
        $("tabDaily").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function activateTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === tabId);
    });
    if (tabId === "tabSingle") {
      renderSingleEtfView();
    } else if (tabId === "tabHistory") {
      renderHistoryTable();
    }
  }

  function wireEvents() {
    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.getAttribute("data-tab")));
    });

    // Main chart controls
    $("chartSeriesSelect").addEventListener("change", (e) => {
      state.mainSeries = e.target.value;
      renderMainChart();
    });
    $("mainRangeGroup").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("mainRangeGroup").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.mainRange = btn.getAttribute("data-range");
        renderMainChart();
      });
    });
    $("toggleHs300Overlay").addEventListener("change", (e) => {
      state.showHs300 = e.target.checked;
      renderMainChart();
    });

    // Tab 1 controls
    $("dateSelect").addEventListener("change", (e) => selectHistoricalDate(e.target.value));
    $("btnPrevDate").addEventListener("click", () => {
      const idx = state.meta.all_dates_desc.indexOf(state.selectedDate);
      if (idx >= 0 && idx < state.meta.all_dates_desc.length - 1) {
        selectHistoricalDate(state.meta.all_dates_desc[idx + 1]);
      }
    });
    $("btnNextDate").addEventListener("click", () => {
      const idx = state.meta.all_dates_desc.indexOf(state.selectedDate);
      if (idx > 0) {
        selectHistoricalDate(state.meta.all_dates_desc[idx - 1]);
      }
    });
    $("btnLatestDate").addEventListener("click", () => selectHistoricalDate(state.latest.latest_date));

    $("tableSearch").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderDailyTable();
    });
    $("exchangeFilter").addEventListener("change", (e) => {
      state.filterExchange = e.target.value;
      renderDailyTable();
    });

    document.querySelectorAll("#dailyTable thead th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.getAttribute("data-sort");
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
        } else {
          state.sortKey = key;
          state.sortDir = key === "code" || key === "index" ? "asc" : "desc";
        }
        renderDailyTable();
      });
    });

    // Export Tab 1 CSV
    $("btnExportDailyTable").addEventListener("click", () => {
      const rows = getFilteredDailyRows();
      const isLatest = state.selectedDate === state.latest.latest_date;
      const headers = [
        "交易日期", "基金代码", "基金名称", "交易所", "宽基类别", "国家队核心",
        "单位净值", "日涨跌幅(%)", "总份额(万份)", "份额增减(万份)", "当日净流入(亿元)", "基金规模(亿元)",
      ];
      if (isLatest) {
        headers.push("近5日净流入(亿元)", "近20日净流入(亿元)", "年初至今净流入(亿元)", "2020至今累计净流入(亿元)");
      }
      const csvRows = rows.map((r) => {
        const base = [
          state.selectedDate, r.code, r.name, r.exchange, r.index, r.core ? "是" : "否",
          r.nav, r.ret_pct ?? "", r.shares_wan, r.share_chg_wan, r.inflow_1d, r.aum_yi,
        ];
        if (isLatest) base.push(r.inflow_5d, r.inflow_20d, r.inflow_ytd, r.inflow_2020);
        return base;
      });
      downloadCsv(`宽基ETF资金流_${state.selectedDate}.csv`, headers, csvRows);
    });

    // Tab 2 controls
    $("singleEtfSelect").addEventListener("change", (e) => {
      state.singleCode = e.target.value;
      state.singleStartDate = "";
      state.singleEndDate = "";
      state.singlePage = 1;
      renderSingleEtfView();
    });
    $("singleRangeGroup").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("singleRangeGroup").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.singleRange = btn.getAttribute("data-range");
        renderSingleEtfView();
      });
    });
    $("singleStartDate").addEventListener("change", async (e) => {
      state.singleStartDate = e.target.value;
      state.singlePage = 1;
      renderSingleEtfTable(await loadSingleEtf(state.singleCode));
    });
    $("singleEndDate").addEventListener("change", async (e) => {
      state.singleEndDate = e.target.value;
      state.singlePage = 1;
      renderSingleEtfTable(await loadSingleEtf(state.singleCode));
    });
    $("btnSingleResetDates").addEventListener("click", async () => {
      const etf = await loadSingleEtf(state.singleCode);
      state.singleStartDate = etf.d[0];
      state.singleEndDate = etf.d[etf.d.length - 1];
      $("singleStartDate").value = state.singleStartDate;
      $("singleEndDate").value = state.singleEndDate;
      state.singlePage = 1;
      renderSingleEtfTable(etf);
    });
    $("btnExportSingleEtf").addEventListener("click", async () => {
      const etf = await loadSingleEtf(state.singleCode);
      const headers = [
        "交易日期", "基金代码", "基金名称", "交易所", "宽基类别",
        "单位净值", "日涨跌幅(%)", "总份额(万份)", "份额增减(万份)", "当日净流入(亿元)", "2020至今累计净流入(亿元)", "基金规模(亿元)",
      ];
      const rows = [];
      for (let i = etf.d.length - 1; i >= 0; i--) {
        if (state.singleStartDate && etf.d[i] < state.singleStartDate) continue;
        if (state.singleEndDate && etf.d[i] > state.singleEndDate) continue;
        rows.push([
          etf.d[i], etf.code, etf.name, etf.exchange, etf.index,
          etf.n[i], etf.r[i] ?? "", etf.s[i], etf.sc[i], etf.f[i], etf.c[i], etf.a[i],
        ]);
      }
      downloadCsv(`${etf.code}_${etf.name}_历史资金流_${state.singleStartDate}_${state.singleEndDate}.csv`, headers, rows);
    });

    // Tab 3 controls
    $("historyYearSelect").addEventListener("change", (e) => {
      state.historyYear = e.target.value;
      state.historyPage = 1;
      renderHistoryTable();
    });
    $("historySortSelect").addEventListener("change", (e) => {
      state.historySort = e.target.value;
      state.historyPage = 1;
      renderHistoryTable();
    });

    const exportSummaryCsv = (filteredOnly) => {
      const prevYear = state.historyYear;
      if (!filteredOnly) state.historyYear = "ALL";
      const rows = getHistoryRows();
      state.historyYear = prevYear;
      const headers = [
        "交易日期", "国家队核心池17只净流入(亿)", "全部主要宽基77只净流入(亿)",
        "沪深300(亿)", "上证50(亿)", "中证500(亿)", "中证1000(亿)", "中证A500(亿)", "创业板(亿)", "科创板(亿)",
        "沪深300ETF(510300)净值", "全部宽基总规模(亿)",
      ];
      const csvRows = rows.map((r) => [
        r.date, r.core, r.all, r.hs300, r.sz50, r.zz500, r.zz1000, r.a500, r.cyb, r.kcb, r.hs300_nav ?? "", r.all_aum,
      ]);
      const suffix = filteredOnly && state.historyYear !== "ALL" ? state.historyYear : "2020至今";
      downloadCsv(`宽基ETF每日汇总_${suffix}.csv`, headers, csvRows);
    };

    $("btnExportHistoryCsv").addEventListener("click", () => exportSummaryCsv(true));
    $("btnExportSummaryAll").addEventListener("click", () => exportSummaryCsv(false));
  }

  async function init() {
    try {
      const [meta, latest, summary] = await Promise.all([
        fetchJson("data/meta.json"),
        fetchJson("data/latest.json"),
        fetchJson("data/daily_summary.json"),
      ]);
      state.meta = meta;
      state.latest = latest;
      state.summary = summary;
      for (const e of meta.etfs) {
        state.etfMap[e.code] = e;
      }

      renderHeaderAndKpis();
      renderIndexPills();
      wireEvents();
      renderMainChart();
      await selectHistoricalDate(latest.latest_date);
    } catch (err) {
      $("statusPill").textContent = "数据加载失败";
      document.querySelector("main").innerHTML = `<div class="panel"><h3>加载数据时出错</h3><p>${err.message}</p></div>`;
      console.error(err);
    }
  }

  init();
})();
