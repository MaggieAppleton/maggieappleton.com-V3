# Chutes inference demand tables

Small public aggregates for a future visual in *Harmonising Agent Time with Human Time*. Checked 9 November 2026. Data by Chutes and William Nixon, Jon Durbin, Florian Standhartinger, Haryadi S. Gunawi, and Juncheng Yang, accompanying [A Year in LLM Serving: Workload Evolution, Caching and Load-Balancing](https://arxiv.org/html/2608.13573v2).

The [upstream repository](https://github.com/HarvardMadSys/chutes_workload) supplies cached Parquet tables. These CSV copies preserve their columns and values. `provenance.json` pins each source URL, revision, byte count, and SHA-256, plus the converted CSV checksum. `DATASET-CARD.md` preserves the pinned dataset card and its **CC BY 4.0** licence declaration; attribute the authors and note the CSV conversion when reusing.

| File | Rows | Meaning |
| --- | ---: | --- |
| `chutes-hour_of_week_requests.csv` | 168 | `dow`, `hour`, `cnt`: total requests in each shifted weekday/hour bin across the full trace; not averages. |
| `chutes-daily_requests.csv` | 367 | `day`, `cnt`: requests per shifted trace day. |
| `chutes-daily_tokens.csv` | 367 | `day`, `tokens`: input plus output tokens for requests with a completion timestamp. |

Both request tables sum to **6,122,413,756** requests, matching the dataset card.

The paper describes collection from 11 April 2025 to 12 April 2026. Public timestamps are shifted to begin at 1970-01-01; relative timing survives, but the original clock hours, weekdays, and timezone are not established. Plot elapsed trace days or relative hours. Do not copy the upstream weekly heatmap's calendar labels: its plotting code also mixes weekday-numbering conventions. No geographic field exists; instance IDs are not regions.

Request counts do not establish GPU utilisation, spare capacity, monetary cost, or off-peak savings. Daily changes also reflect longer-term workload growth. These tables cannot support regional demand maps or a price curve.

[SageServe](https://arxiv.org/html/2502.14617v3) publishes curves for three US serving regions, but the promised trace files were absent from its repository when checked ([issue 2](https://github.com/shashwatj07/SageServe/issues/2), [issue 4](https://github.com/shashwatj07/SageServe/issues/4)). Serving regions do not locate users. No regional dataset is included here.
