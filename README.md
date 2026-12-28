# 中国宽基 ETF 资金流向监控 (CN Broad-Based ETF Flow Tracker)

追踪沪深两市 **77 只主要宽基 ETF**（含 **17 只国家队/中央汇金核心风向标**）自 **2020-01-02 至今** 的每日份额变动、单位净值与资金净流入/流出。

- **数据源**：
  - 上交所官方每日 ETF 份额统计 (`COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L`)
  - 深交所官方每日基金规模报表 (`scsj_fund_jjgm`)
  - 公开基金历史单位净值（含份额拆分自动校正）
- **计算公式**：
  `当日净流入(亿元) = (当日总份额 - 调整后前日总份额)(万份) × 当日单位净值 ÷ 10000`
- **自动更新**：通过 GitHub Actions 在每个中国交易日 **北京时间 09:30（及 10:15 补偿核查）** 自动抓取最新数据并发布到 GitHub Pages。
- **零外部依赖**：抓取脚本 `scripts/update_data.py` 仅使用 Python 3 标准库。

## 本地运行

```bash
# 每日增量更新
python scripts/update_data.py --mode daily

# 历史全量回补 (2020-01-02 至今)
python scripts/update_data.py --mode backfill

# 本地预览网页
python -m http.server 8000 --directory docs
```
