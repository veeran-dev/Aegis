# BharatStock AI

## Product Requirements Document (PRD) & System Architecture

**Project:** BharatStock AI  
**Document Type:** Product Requirements & Technical Architecture  
**Version:** 1.0  
**Status:** Proposed Architecture – Initial Development Planning  
**Target Market:** Indian Equity Markets (NSE)  
**Primary Broker:** Zerodha Kite Connect  
**Architecture Approach:** Modular, Event-Driven, AI-Assisted Trading Platform

---

# 1. Project Overview

## 1.1 Introduction

BharatStock AI is an AI-assisted algorithmic trading platform designed for the Indian stock market.

The platform combines:

- Fundamental analysis
- Technical analysis
- Multiple trading strategies
- Real-time market data
- Company and market news intelligence
- Portfolio intelligence and capital allocation
- Risk management
- Automated broker execution
- Live position monitoring
- Post-trade analytics

The objective is to identify favorable trading opportunities, evaluate them against market conditions and portfolio constraints, and execute trades only when all required validations pass.

The system should prioritize capital preservation, disciplined execution, explainability and controlled risk rather than maximizing the number of trades.

## 1.2 Product Vision

Build an intelligent trading platform that:

1. Understands company fundamentals.
2. Monitors real-time market movements.
3. Identifies technically favorable trading opportunities.
4. Evaluates multiple trading strategies independently.
5. Understands company-specific and market-wide news.
6. Considers existing portfolio exposure before recommending trades.
7. Allocates capital based on predefined portfolio policies.
8. Enforces deterministic risk controls.
9. Executes approved trades through a broker.
10. Continuously monitors open positions.
11. Evaluates performance and improves strategy selection through measurable analysis.

## 1.3 Core Design Principle

**AI recommends. Strategies identify opportunities. Portfolio Intelligence allocates capital. Risk Management authorizes risk. Execution places orders.**

No AI model should independently bypass deterministic risk controls or directly execute unrestricted broker orders.

---

# 2. Product Goals and Non-Goals

## 2.1 Product Goals

- Identify fundamentally eligible stocks.
- Support real-time market data ingestion.
- Evaluate multiple technical indicators and trading strategies.
- Monitor market sentiment and company-specific events.
- Detect breaking news that could materially affect stock prices.
- Manage total trading capital and allocation limits.
- Prevent excessive concentration in individual stocks or sectors.
- Enforce maximum loss and exposure limits.
- Execute trades through Zerodha Kite.
- Monitor open positions and exit conditions.
- Maintain a complete audit trail for every trading decision.
- Support paper trading before live deployment.

## 2.2 Non-Goals for Initial MVP

The initial release will not attempt to:

- Guarantee a fixed daily or per-trade profit.
- Trade every eligible stock.
- Execute trades based solely on LLM-generated predictions.
- Build a high-frequency trading platform.
- Support multiple brokers immediately.
- Implement every possible technical strategy.
- Build a fully autonomous self-modifying trading algorithm.
- Introduce unnecessary microservices.
- Depend on macroeconomic predictions as mandatory trading rules.

These can be considered future enhancements when the core platform is stable.

---

# 3. Overall System Architecture

## 3.1 High-Level Architecture

The system consists of the following logical layers:

1. Data Ingestion & Normalization
2. Fundamental Analysis
3. Technical Analysis
4. Strategy Engine
5. News & Sentiment Intelligence
6. Portfolio Intelligence
7. Decision Validation / AI Supervisor
8. Risk Management
9. Broker Execution
10. Live Position Monitoring
11. Post-Trade Analytics

## 3.2 Architecture Diagram

```mermaid
flowchart TD
    START["BharatStock AI"]

    subgraph DATA["1. DATA INGESTION"]
        MD["Live Market Data"]
        FD["Fundamental Data"]
        ND["News & Exchange Announcements"]
        NORMALIZE["Data Validation & Normalization"]
        MD --> NORMALIZE
        FD --> NORMALIZE
        ND --> NORMALIZE
    end

    START --> NORMALIZE

    subgraph ANALYSIS["2. ANALYSIS"]
        FUND["Fundamental Analysis"]
        TECH["Technical Analysis"]
        NEWS["News & Sentiment"]
        EVENT["Real-Time Event Intelligence"]
        NORMALIZE --> FUND
        NORMALIZE --> TECH
        NORMALIZE --> NEWS
        NORMALIZE --> EVENT
    end

    subgraph STRATEGY["3. STRATEGY"]
        STRAT["Strategy Engine"]
        FUND --> STRAT
        TECH --> STRAT
    end

    subgraph PORTFOLIO["4. PORTFOLIO"]
        PI["Portfolio Intelligence<br/>Capital Allocation<br/>Stock / Sector / Strategy Limits<br/>Holdings / Exposure / Reserved Capital"]
    end

    subgraph DECISION["5. DECISION"]
        DV["Decision Validation / AI Supervisor"]
        CHECK{"Trade Eligible?"}
        STRAT --> DV
        NEWS --> DV
        EVENT --> DV
        PI --> DV
        DV --> CHECK
    end

    subgraph RISK["6. RISK"]
        RM["Risk Management<br/>Position Sizing<br/>Maximum Loss<br/>Exposure Validation<br/>Daily Loss Limit"]
    end

    CHECK -->|No| NO["Reject / Watchlist"]
    CHECK -->|Yes| RM
    PI --> RM

    subgraph EXECUTION["7. EXECUTION"]
        BROKER["Execution Service"]
        KITE["Zerodha Kite Connect"]
        BROKER --> KITE
    end

    RM -->|Approved| BROKER
    RM -->|Rejected| NO

    subgraph MONITOR["8. MONITORING"]
        PM["Live Position Monitor"]
        NR["News-Triggered Risk Review"]
        RA["Risk Policy Action<br/>Continue / Reduce / Exit"]
        PM --> RA
        NR --> RA
    end

    KITE --> PM
    KITE --> PI
    EVENT --> NR
    NORMALIZE --> PM
    RA -->|Exit / Reduce| RM
    RA -->|Position Closed| POST

    subgraph ANALYTICS["9. POST-TRADE"]
        POST["Post-Trade Analytics<br/>P&L / Slippage / Charges<br/>Strategy Performance / Audit"]
    end

    NO --> POST
    KITE --> POST
    POST -.-> STRAT
```

Note: This is a logical architecture. It does not require every component to be deployed as an independent microservice.

---

# 4. Individual Service Responsibilities

## 4.1 Data Ingestion & Normalization Service

### Purpose

Responsible for collecting data from external providers, validating it and providing a consistent format to downstream modules.

### Data Sources

**Market Data**

- TrueData
- DalalOS
- Zerodha Kite WebSocket

**Fundamental Data**

- Screener.in
- Company financial statements
- NSE / BSE corporate announcements
- Other supported financial data providers

**News Data**

- Financial news APIs
- RSS feeds
- Economic Times
- Financial Times
- Other financial news publishers
- NSE / BSE announcements
- Company investor relations announcements

### Responsibilities

- Connect to external data providers.
- Maintain WebSocket connections.
- Subscribe to selected instruments.
- Receive live ticks and market updates.
- Retrieve historical candles.
- Normalize different provider data formats.
- Validate timestamps and instrument identifiers.
- Detect stale or missing data.
- Handle provider disconnections.
- Reconnect and recover subscriptions.
- Deduplicate incoming events where applicable.
- Maintain data source metadata.
- Publish normalized events to internal consumers.

### Important Requirements

- Every market event should have an exchange or provider timestamp where available.
- Track ingestion time separately from event time.
- Detect stale market feeds.
- Never silently replace missing data with fabricated values.
- Support provider health monitoring.
- Support graceful degradation when a data provider becomes unavailable.

### Example Output

```json
{
  "symbol": "RELIANCE",
  "instrumentToken": "123456",
  "exchange": "NSE",
  "lastPrice": 1450.5,
  "volume": 125000,
  "eventTimestamp": "2026-12-16T09:30:00+05:30",
  "receivedAt": "2026-12-16T09:30:00.120+05:30",
  "source": "market-data-provider"
}
```

The values above are illustrative.

---

## 4.2 Fundamental Analysis Service

### Purpose

Evaluate company quality and identify stocks eligible for further trading analysis.

Fundamental analysis is primarily responsible for stock universe selection, not precise trade timing.

### Responsibilities

- Retrieve company financial information.
- Evaluate revenue growth.
- Evaluate profit growth.
- Analyze operating margins.
- Evaluate debt and leverage.
- Analyze cash flow.
- Evaluate return on equity and return on capital.
- Examine promoter holding and pledge information where reliable.
- Evaluate earnings consistency.
- Identify financial deterioration.
- Identify companies with significant financial risks.
- Apply minimum liquidity and tradability filters.

### Screening Categories

1. Financial health
2. Business growth
3. Profitability
4. Debt and leverage
5. Cash flow quality
6. Valuation
7. Corporate governance indicators
8. Trading liquidity and volatility eligibility

### Output

A structured stock eligibility result.

```json
{
  "symbol": "RELIANCE",
  "eligible": true,
  "fundamentalScore": 82,
  "riskFlags": [],
  "screeningVersion": "1.0",
  "lastUpdated": "2026-12-16T08:00:00+05:30"
}
```

### Important Rules

- Do not run a complete fundamental analysis on every market tick.
- Refresh data when new financial results or material company announcements arrive.
- Maintain source timestamps.
- Distinguish unavailable data from negative financial performance.
- Fundamental eligibility does not guarantee short-term price appreciation.

---

## 4.3 Technical Analysis Service

### Purpose

Analyze price and volume behavior to identify favorable market conditions.

### Responsibilities

- Process live tick data.
- Aggregate ticks into candles.
- Maintain OHLCV candle history.
- Calculate technical indicators.
- Identify price patterns.
- Identify support and resistance levels.
- Evaluate market momentum.
- Detect volatility changes.
- Generate technical signals.

### Initial Technical Indicators

**Trend**

- SMA
- EMA
- Moving Average Crossovers

**Momentum**

- RSI
- MACD
- Rate of Change

**Volatility**

- ATR
- Bollinger Bands

**Volume**

- Volume Moving Average
- Relative Volume
- Volume Breakout

**Price Action**

- Support and Resistance
- Breakout and Breakdown
- Candlestick patterns
- Higher Highs / Higher Lows
- Lower Highs / Lower Lows

### Timeframes

Initial support:

- 1-minute candles
- 5-minute candles
- 15-minute candles
- Daily candles

The primary strategy timeframe can initially be 5 minutes, while longer timeframes provide additional context.

### Output

```json
{
  "symbol": "RELIANCE",
  "timeframe": "5m",
  "trend": "BULLISH",
  "rsi": 58.4,
  "macdSignal": "BULLISH",
  "volumeSignal": "ABOVE_AVERAGE",
  "technicalScore": 76,
  "generatedAt": "2026-12-16T09:35:00+05:30"
}
```

All sample values are illustrative.

---

## 4.4 Strategy Engine

### Purpose

Evaluate independent trading strategies and generate trade proposals.

The strategy engine should not directly execute broker orders.

### Responsibilities

- Register trading strategies.
- Evaluate strategy-specific entry conditions.
- Evaluate exit conditions.
- Calculate proposed entry prices.
- Calculate target prices.
- Calculate stop-loss levels.
- Calculate risk-to-reward ratios.
- Identify conflicting strategy signals.
- Track strategy performance.
- Enable or disable strategies through configuration.
- Generate standardized trade proposals.

### Initial Strategy Categories

- Trend Following
- Moving Average Crossover
- Momentum
- Breakout
- Support and Resistance
- Pullback
- Volume Breakout
- Mean Reversion

These are candidates for research and testing, not proven profitable strategies.

### Strategy Interface

Every strategy should follow a common contract.

```typescript
interface TradingStrategy {
  id: string;
  name: string;

  evaluate(context: StrategyContext): Promise<StrategySignal>;
}
```

### Strategy Signal

```typescript
interface StrategySignal {
  strategyId: string;
  symbol: string;

  direction: 'BUY' | 'SELL' | 'HOLD';

  entryPrice?: number;
  targetPrice?: number;
  stopLoss?: number;

  confidence?: number;
  riskRewardRatio?: number;

  reason: string;
  timestamp: string;
}
```

A strategy proposes a trade. It does not approve capital allocation or risk.

---

## 4.5 News & Sentiment Intelligence Service

### Purpose

Understand company-specific news, industry developments and overall market sentiment.

This service has two distinct responsibilities:

1. Periodic company and market sentiment analysis.
2. Real-time breaking news and event intelligence.

### A. Periodic News Intelligence

Examples:

- Quarterly results
- Revenue and profit announcements
- New orders
- Sales growth
- Business expansion
- Management changes
- Sector developments
- Industry demand
- Regulatory changes
- Company guidance

This helps understand the broader company and sector outlook.

### B. Real-Time Breaking News Intelligence

Examples:

- Fraud allegations
- Unexpected large order wins
- Regulatory investigations
- Major contract cancellations
- Management resignations
- Plant shutdowns
- Court judgments
- Material corporate announcements

### Event Intelligence Responsibilities

- Detect incoming news.
- Identify the affected company.
- Map the company to the correct stock symbol.
- Classify the event.
- Determine source reliability.
- Evaluate event materiality.
- Evaluate urgency.
- Determine whether the news is verified, unverified or disputed.
- Detect duplicate reports.
- Identify publication time and ingestion time.
- Estimate potential affected sectors and related securities.
- Generate structured event signals.

### Suggested Event Categories

- FINANCIAL_RESULTS
- LARGE_ORDER
- FRAUD_ALLEGATION
- REGULATORY_ACTION
- MANAGEMENT_CHANGE
- CORPORATE_ACTION
- BUSINESS_EXPANSION
- ORDER_CANCELLATION
- LEGAL_DEVELOPMENT
- SECTOR_DEVELOPMENT

### Suggested Event Output

```json
{
  "eventId": "event-001",
  "symbol": "ICICIBANK",
  "category": "REGULATORY_ACTION",
  "source": "financial-news-provider",
  "sourceReliability": "HIGH",
  "materiality": "HIGH",
  "urgency": "HIGH",
  "verificationStatus": "PENDING",
  "publishedAt": "2026-12-16T09:30:00+05:30",
  "receivedAt": "2026-12-16T09:30:02+05:30",
  "summary": "Illustrative event summary",
  "affectedEntities": ["ICICIBANK"]
}
```

### News Integration

Breaking news must affect two paths:

**New Trades**

- Send event intelligence to Decision Validation.
- Block, defer or re-evaluate affected trade candidates according to policy.
- Require additional verification for unconfirmed high-impact events.

**Existing Positions**

- Send event signals to Position Monitoring.
- Trigger a risk review.
- Apply predefined risk policies.
- Allow Risk Management to authorize reduce or exit actions.

### Important Rule

LLM-generated news sentiment must never independently place orders.

News analysis should be treated as an input to decision-making, not as a guaranteed prediction of price movement.

---

## 4.6 Portfolio Intelligence Service

### Purpose

Portfolio Intelligence is responsible for capital allocation, portfolio context and budget management.

It determines how much capital is available and how much can be allocated to individual stocks, sectors and strategies.

This is a core business module, not merely a portfolio display feature.

### Responsibilities

#### A. Capital Management

- Maintain total trading capital.
- Track available capital.
- Track deployed capital.
- Track reserved capital.
- Track realized and unrealized P&L.
- Account for pending orders.
- Prevent duplicate allocation of the same capital.

#### B. Stock-Level Allocation

- Define maximum allocation per stock.
- Track existing stock exposure.
- Calculate available stock allocation.
- Prevent excessive concentration.
- Consider open orders and reserved funds.

#### C. Sector-Level Allocation

- Maintain sector allocation limits.
- Track total exposure by sector.
- Calculate remaining sector budget.
- Prevent excessive sector concentration.

Example sectors:

- Banking
- IT
- Auto
- Pharma
- FMCG
- Energy
- Infrastructure

#### D. Strategy-Level Allocation

- Assign capital limits to individual strategies.
- Track deployed capital by strategy.
- Prevent one strategy from consuming the entire trading budget.
- Compare strategy performance.
- Support strategy-specific allocation policies.

#### E. Portfolio Exposure

- Track current holdings.
- Track open positions.
- Track pending orders.
- Track sector concentration.
- Track correlated exposures.
- Estimate portfolio downside risk.
- Identify excessive exposure.

#### F. Capital Reservation

Before execution, capital should be reserved for an approved order.

This prevents concurrent strategies from using the same available budget.

When an order is rejected or cancelled, the reservation should be released or reconciled.

### Portfolio Allocation Example

Illustrative capital: ₹1,00,000.

| Allocation Category |    Budget |
| ------------------- | --------: |
| Banking             |   ₹30,000 |
| IT                  |   ₹20,000 |
| Auto                |   ₹20,000 |
| Other sectors       |   ₹20,000 |
| Unallocated reserve |   ₹10,000 |
| Total               | ₹1,00,000 |

These are sample allocations, not recommended investment percentages.

### Portfolio Intelligence vs Risk Management

Portfolio Intelligence:

- Determines available budget.
- Maintains allocation policies.
- Calculates stock and sector exposure.
- Reserves capital.

Risk Management:

- Validates maximum permitted loss.
- Validates position sizing.
- Checks stop-loss and risk limits.
- Approves or rejects the proposed order.

Portfolio Intelligence does not replace final risk authorization.

---

## 4.7 Decision Validation / AI Supervisor

### Purpose

Act as the decision coordination layer.

It combines information from Fundamental Analysis, Technical Analysis, Strategy Engine, News Intelligence and Portfolio Intelligence.

### Inputs

- Fundamental eligibility
- Technical signals
- Strategy proposals
- Market sentiment
- Company news
- Breaking event signals
- Portfolio context
- Available capital
- Existing exposure

### Responsibilities

- Validate stock eligibility.
- Evaluate strategy signals.
- Evaluate conflicting signals.
- Consider market and company news.
- Identify material event risks.
- Consider existing portfolio exposure.
- Determine whether the trade should proceed for risk approval.
- Explain the decision.
- Record decision evidence.
- Return a structured recommendation.

### Possible Decisions

- APPROVE_FOR_RISK_REVIEW
- REJECT
- WAIT
- WATCHLIST
- REEVALUATE

### AI Responsibilities

AI may:

- Summarize company news.
- Interpret event context.
- Explain conflicting signals.
- Compare strategy proposals.
- Provide decision reasoning.
- Identify missing information.

AI must not:

- Override risk limits.
- Bypass portfolio allocation.
- Directly place broker orders.
- Invent missing market data.
- Treat unverified news as confirmed facts.

### Important Architecture Rule

The AI Supervisor is not the final execution authority.

The deterministic Risk Management module has the final authority over order approval.

---

## 4.8 Risk Management Service

### Purpose

Protect capital by enforcing predefined risk policies before and after trade execution.

This service must be deterministic, testable and independent of LLM behavior.

### Pre-Trade Risk Checks

- Maximum capital per trade.
- Maximum loss per trade.
- Available portfolio budget.
- Stock allocation limit.
- Sector allocation limit.
- Strategy allocation limit.
- Maximum number of open positions.
- Maximum trades per day.
- Daily loss limit.
- Minimum risk-to-reward ratio.
- Stop-loss validity.
- Data freshness.
- Liquidity requirements.
- Duplicate order protection.

### Position Sizing

A basic risk-based position sizing formula:

Position Risk Amount = Trading Capital × Risk Percentage

Quantity = Position Risk Amount ÷ Absolute(Entry Price − Stop-Loss Price)

The final quantity must also respect:

- Available capital.
- Stock allocation limit.
- Sector allocation limit.
- Exchange lot sizes where applicable.
- Liquidity constraints.
- Broker restrictions.
- Applicable charges and execution constraints.

### Post-Trade Risk Monitoring

- Monitor open positions.
- Monitor stop-loss levels.
- Monitor trailing stop conditions.
- Monitor daily realized and unrealized P&L.
- Monitor total portfolio exposure.
- React to material breaking news.
- Trigger predefined exit or restriction policies.
- Detect abnormal market or broker conditions.

### Safety Controls

- Daily loss circuit breaker.
- Maximum drawdown limits.
- Cooldown after consecutive losses.
- Maximum open positions.
- Emergency kill switch.
- Stale market data protection.
- Broker connectivity protection.

### Final Responsibility

Every new order and every risk-sensitive exit action must pass through the appropriate risk policy checks.

A signal to exit does not guarantee execution, particularly during circuit limits, illiquidity or broker outages.

---

## 4.9 Execution Service

### Purpose

Execute approved trading instructions through the broker.

### Initial Broker

Zerodha Kite Connect.

### Responsibilities

- Connect to broker APIs.
- Authenticate and manage sessions.
- Place orders.
- Modify orders.
- Cancel orders.
- Track order status.
- Handle partial fills.
- Handle order rejections.
- Handle broker errors.
- Reconcile actual fills.
- Track average execution price.
- Track executed quantity.
- Maintain order lifecycle history.
- Prevent duplicate order submissions.
- Handle retry and idempotency rules.

### Order Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING_APPROVAL
    PENDING_APPROVAL --> REJECTED
    PENDING_APPROVAL --> APPROVED
    APPROVED --> SUBMITTED
    SUBMITTED --> OPEN
    OPEN --> PARTIALLY_FILLED
    PARTIALLY_FILLED --> FILLED
    OPEN --> FILLED
    OPEN --> CANCELLED
    OPEN --> REJECTED
    PARTIALLY_FILLED --> CANCELLED
    FILLED --> [*]
    CANCELLED --> [*]
    REJECTED --> [*]
```

### Important Requirements

- Never assume an order was filled just because the API accepted the request.
- Confirm order status through broker responses and reconciliation.
- Handle duplicate events safely.
- Persist every order state transition.
- Do not retry a potentially accepted order without checking its actual status.

---

## 4.10 Live Position Monitoring Service

### Purpose

Continuously monitor open positions and detect when action is required.

### Responsibilities

- Subscribe to live price updates.
- Track current market price.
- Track entry price.
- Track quantity.
- Calculate unrealized P&L.
- Monitor stop-loss.
- Monitor target.
- Monitor trailing stop.
- Detect significant volatility changes.
- Receive breaking news event signals.
- Trigger risk reviews.
- Initiate approved exit workflows.
- Reconcile position state with broker holdings.

### Position Monitoring Flow

```mermaid
flowchart TD
    A["Open Position"]
    B["Live Market Data"]
    C["Position Monitor"]
    D["News Event Signal"]
    E["Risk Condition Evaluation"]
    F{"Action Required?"}
    G["Continue Monitoring"]
    H["Risk Management"]
    I["Exit / Reduce / Modify Proposal"]
    J["Execution Service"]
    A --> C
    B --> C
    D --> E
    C --> E
    E --> F
    F -->|No| G
    G --> C
    F -->|Yes| H
    H --> I
    I --> J
```

The Position Monitor should not independently bypass Risk Management or send unrestricted broker orders.

---

## 4.11 Post-Trade Analytics Service

### Purpose

Measure trading performance and provide evidence for improving strategy quality.

### Responsibilities

- Track realized P&L.
- Track unrealized P&L.
- Calculate net P&L after charges.
- Track slippage.
- Track execution latency.
- Track win rate.
- Track average profit.
- Track average loss.
- Track maximum drawdown.
- Track risk-to-reward performance.
- Track strategy-specific results.
- Track performance by stock.
- Track performance by sector.
- Track news-related trade outcomes.
- Maintain a complete decision audit trail.

### Important Metrics

- Win Rate
- Profit Factor
- Average R Multiple
- Expectancy
- Maximum Drawdown
- Net Profit
- Slippage
- Brokerage and Other Charges
- Strategy Performance
- Rejection Rate
- Execution Failure Rate

### Learning and Feedback

Analytics may provide evidence for:

- Strategy configuration changes.
- Strategy enable/disable decisions.
- Improved filters.
- Better event classification.
- Better execution policies.

Any automated strategy modification must require validation, versioning and controlled rollout.

The system should not silently modify live trading behavior based on a small number of trades.

---

# 5. End-to-End Trade Lifecycle

The following is the primary trade lifecycle.

1. Market data provider sends live market updates.
2. Data Ingestion validates and normalizes the data.
3. Fundamental Analysis selects eligible stocks.
4. Technical Analysis evaluates price and volume conditions.
5. Strategy Engine evaluates configured strategies.
6. News Intelligence evaluates market and company events.
7. Decision Validation combines the available signals.
8. Portfolio Intelligence provides capital and allocation limits.
9. Decision Validation determines whether the opportunity should proceed.
10. Risk Management performs final risk checks.
11. Portfolio allocation is reserved for the approved order.
12. Execution Service submits the order through Zerodha Kite.
13. Broker confirms order status and actual fills.
14. Portfolio Intelligence updates holdings and available capital.
15. Position Monitor tracks the open position.
16. News events can trigger an additional risk review.
17. Risk Management approves any required exit or reduction action.
18. Execution Service executes the exit order.
19. Post-Trade Analytics records the complete trade outcome.

---

# 6. Data Architecture

## 6.1 Suggested Data Storage

Storage technologies should be selected based on workload and operational requirements.

| Data                               | Suggested Storage                                         |
| ---------------------------------- | --------------------------------------------------------- |
| User and application configuration | PostgreSQL                                                |
| Orders and executions              | PostgreSQL                                                |
| Holdings and portfolio state       | PostgreSQL                                                |
| Trade decision audit               | PostgreSQL                                                |
| Market tick and candle history     | TimescaleDB or suitable time-series storage               |
| News articles and event metadata   | PostgreSQL                                                |
| Raw news documents                 | Object storage where needed                               |
| Short-lived cache                  | Redis                                                     |
| Background jobs                    | BullMQ / Redis                                            |
| Event transport                    | Internal event bus initially; message broker if justified |

These are proposed options, not mandatory technology decisions.

## 6.2 Core Domain Entities

- Instrument
- MarketTick
- Candle
- FundamentalSnapshot
- TechnicalSnapshot
- NewsArticle
- NewsEvent
- Strategy
- StrategySignal
- TradeCandidate
- Portfolio
- PortfolioAllocation
- CapitalReservation
- Holding
- Position
- RiskAssessment
- TradeOrder
- OrderExecution
- Trade
- TradeDecisionAudit
- StrategyPerformance

## 6.3 Important Data Rules

- Store timestamps with timezone awareness.
- Prefer exchange timestamps for market events where available.
- Preserve provider and ingestion timestamps.
- Store the source of every external data point.
- Track data quality and verification state.
- Version strategy configurations.
- Record the exact inputs used for every trade decision.
- Reconcile local portfolio state with broker state.

---

# 7. MCP and AI Integration Architecture

## 7.1 Role of MCP

Model Context Protocol (MCP) can expose selected capabilities to AI models through standardized tools.

MCP should be treated as an integration interface, not as the core trading engine.

## 7.2 Suggested MCP Server Boundaries

| MCP Server             | Responsibilities                                     |
| ---------------------- | ---------------------------------------------------- |
| Market Data MCP        | Live market snapshots, candles, historical data      |
| Fundamental MCP        | Company financials and screening results             |
| Technical Analysis MCP | Indicators and technical signals                     |
| Strategy MCP           | Strategy evaluation and trade proposals              |
| News Intelligence MCP  | News search, event summaries and verification status |
| Portfolio MCP          | Holdings, budget and exposure information            |
| Risk MCP               | Risk assessments and approval status                 |
| Broker MCP             | Restricted broker operations and order status        |

These are logical boundaries. They do not require eight independently deployed MCP servers.

## 7.3 MCP Security

- Use least-privilege permissions.
- Prefer read-only tools for market research.
- Restrict broker tools.
- Validate all tool arguments.
- Never expose broker credentials to LLM prompts.
- Require deterministic risk approval before execution.
- Maintain tool-call audit logs.
- Protect against prompt injection through external news content.
- Treat all retrieved news and third-party content as untrusted data.

## 7.4 AI Model Responsibilities

AI can be used for:

- News interpretation.
- Company event classification.
- Sentiment summarization.
- Conflicting signal explanations.
- Trade decision explanations.
- Strategy research.
- Post-trade reasoning summaries.

AI should not be the sole authority for:

- Capital allocation.
- Position sizing.
- Risk limits.
- Broker execution.
- Portfolio reconciliation.

These operations require deterministic application logic.

---

# 8. Non-Functional Requirements

## 8.1 Reliability

- Automatic provider reconnection.
- Graceful failure handling.
- Durable order state.
- Broker reconciliation.
- Idempotent order processing.
- Background job recovery.
- Monitoring and alerting.

## 8.2 Performance

- Process live market events with controlled latency.
- Avoid unnecessary full-database queries for every tick.
- Cache frequently accessed reference data.
- Use efficient indicator calculations.
- Separate high-frequency market updates from slower fundamental and news workflows.
- Measure end-to-end decision latency.

Performance targets should be defined after measuring actual provider latency and infrastructure capacity.

## 8.3 Scalability

- Support an expanding stock universe.
- Support multiple strategies.
- Support multiple data providers.
- Support parallel strategy evaluation.
- Allow independent scaling of high-throughput modules when necessary.

## 8.4 Observability

- Structured logs.
- Metrics.
- Distributed tracing where appropriate.
- Provider health monitoring.
- WebSocket health.
- Order lifecycle monitoring.
- Strategy execution monitoring.
- Risk rejection tracking.
- Decision audit logs.

## 8.5 Security

- Store API credentials in secure secret management.
- Never commit credentials to source control.
- Encrypt sensitive data in transit.
- Apply authentication and authorization.
- Restrict broker operations.
- Audit all trading-related actions.

---

# 9. Suggested Technical Stack

The following stack aligns with the proposed architecture and can be adjusted during implementation.

| Layer               | Suggested Technology                           |
| ------------------- | ---------------------------------------------- |
| Frontend            | React / Next.js                                |
| Language            | TypeScript                                     |
| Backend             | NestJS                                         |
| API                 | REST / WebSocket                               |
| Database            | PostgreSQL                                     |
| ORM                 | Prisma                                         |
| Cache               | Redis                                          |
| Background Jobs     | BullMQ                                         |
| Market Data         | TrueData / DalalOS / Kite WebSocket            |
| Broker              | Zerodha Kite Connect                           |
| Fundamentals        | Screener.in / Supported financial data sources |
| News                | RSS / News APIs / NSE / BSE announcements      |
| AI Integration      | Claude / Other supported LLMs                  |
| AI Tool Integration | MCP                                            |
| Deployment          | Docker                                         |
| Monitoring          | OpenTelemetry-compatible monitoring stack      |

The initial implementation should favor a modular monolith with clear module boundaries.

---

# 10. Initial Project Structure

Suggested NestJS modular structure:

```text
bharatstock-ai/
│
├── apps/
│   ├── api/
│   ├── market-data-worker/
│   └── trading-worker/
│
├── libs/
│   ├── common/
│   ├── domain/
│   ├── database/
│   ├── integrations/
│   │   ├── market-data/
│   │   ├── broker/
│   │   ├── fundamentals/
│   │   ├── news/
│   │   └── ai/
│   │
│   ├── modules/
│   │   ├── data-ingestion/
│   │   ├── fundamental-analysis/
│   │   ├── technical-analysis/
│   │   ├── strategy-engine/
│   │   ├── news-intelligence/
│   │   ├── portfolio-intelligence/
│   │   ├── decision-validation/
│   │   ├── risk-management/
│   │   ├── execution/
│   │   ├── position-monitoring/
│   │   └── post-trade-analytics/
│   │
│   └── mcp/
│       ├── market-data/
│       ├── fundamental/
│       ├── technical/
│       ├── strategy/
│       ├── news/
│       ├── portfolio/
│       ├── risk/
│       └── broker/
│
├── prisma/
├── test/
├── fixtures/
├── docker/
├── docs/
│   ├── architecture/
│   ├── decisions/
│   ├── api/
│   └── operations/
│
├── .env.example
├── docker-compose.yml
├── package.json
└── README.md
```

This is a suggested structure. Avoid creating empty modules or deploying workers before their need is established.

---

# 11. Development Roadmap

Development should be incremental. Each phase should produce a working and testable outcome.

## Phase 1 – Project Foundation

- Initialize repository and workspace.
- Configure TypeScript.
- Configure NestJS.
- Configure database and Prisma.
- Set up Redis.
- Establish module boundaries.
- Configure logging and error handling.
- Establish coding standards.
- Set up unit and integration tests.
- Configure Docker development environment.

**Deliverable:** Running application foundation.

## Phase 2 – Market Data Integration

- Integrate selected market data provider.
- Establish WebSocket connection.
- Subscribe to instrument tokens.
- Normalize tick data.
- Build candle aggregation.
- Store required market data.
- Implement reconnection and stale-data checks.

**Deliverable:** Reliable market data pipeline.

## Phase 3 – Fundamental Screening

- Integrate fundamental data sources.
- Create company financial data models.
- Implement eligibility rules.
- Create stock universe.
- Support periodic updates.
- Add data freshness checks.

**Deliverable:** Fundamentally eligible stock universe.

## Phase 4 – Technical Analysis

- Implement candle processing.
- Implement technical indicators.
- Add price action analysis.
- Add technical signal contracts.
- Validate calculations with fixtures.

**Deliverable:** Technical analysis engine.

## Phase 5 – Strategy Engine

- Define strategy interface.
- Implement selected initial strategies.
- Add entry, target and stop-loss proposals.
- Add strategy configuration.
- Add signal conflict handling.
- Add recorded-data replay tests.

**Deliverable:** Strategy evaluation engine.

## Phase 6 – News Intelligence

- Integrate news feeds.
- Integrate relevant exchange announcements.
- Implement company-to-symbol mapping.
- Implement event classification.
- Implement source reliability and verification.
- Add duplicate detection.
- Build real-time event routing.
- Add event impact evaluation.

**Deliverable:** News and breaking event intelligence.

## Phase 7 – Portfolio Intelligence

- Implement capital management.
- Implement stock allocation.
- Implement sector allocation.
- Implement strategy allocation.
- Track holdings and open orders.
- Implement capital reservation.
- Implement portfolio exposure calculations.

**Deliverable:** Portfolio budgeting and allocation engine.

## Phase 8 – Decision Validation & Risk

- Combine strategy and analysis signals.
- Add decision policies.
- Integrate AI Supervisor.
- Implement deterministic risk rules.
- Implement position sizing.
- Add daily loss limits.
- Add emergency kill switch.
- Add risk audit logs.

**Deliverable:** Validated trade proposal and risk approval pipeline.

## Phase 9 – Broker Execution

- Integrate Zerodha Kite Connect.
- Implement order lifecycle.
- Implement order reconciliation.
- Handle partial fills and rejections.
- Add duplicate-order protection.
- Implement paper execution adapter.

**Deliverable:** Broker execution and paper execution.

## Phase 10 – Position Monitoring

- Track live positions.
- Monitor stop-loss and target.
- Implement trailing stops.
- Integrate breaking news risk signals.
- Implement exit workflows.
- Reconcile broker positions.

**Deliverable:** Live position monitoring.

## Phase 11 – Post-Trade Analytics

- Calculate P&L.
- Record charges and slippage.
- Measure strategy performance.
- Track drawdown.
- Analyze rejected trades.
- Build performance reports.

**Deliverable:** Trading performance analytics.

## Phase 12 – Paper Trading Validation

- Run the complete pipeline in paper mode.
- Record all trade decisions.
- Simulate realistic execution.
- Validate order lifecycle behavior.
- Test news-triggered decisions.
- Evaluate strategy performance across different conditions.
- Fix operational and logic failures.

**Deliverable:** Evidence-based readiness assessment for controlled live deployment.

---

# 12. Testing Strategy

Testing is a core requirement, not a final development activity.

## 12.1 Unit Testing

Every important business module should have unit tests.

Priority areas:

- Fundamental screening rules.
- Indicator calculations.
- Strategy evaluation.
- News classification and event mapping.
- Portfolio allocation.
- Capital reservation.
- Position sizing.
- Risk validation.
- Order state transitions.
- P&L calculation.

## 12.2 Integration Testing

Test:

- Market data provider integration.
- Database persistence.
- Redis and job processing.
- News ingestion.
- Portfolio updates.
- Broker adapter behavior.
- Order reconciliation.

## 12.3 Simulation and Replay Testing

Use recorded market events to replay the same scenarios repeatedly.

This enables:

- Regression testing.
- Indicator validation.
- Strategy behavior comparison.
- News event routing validation.
- Risk rule validation.
- Order lifecycle testing.

## 12.4 Paper Trading

Paper trading should simulate:

- Bid/ask spread.
- Slippage.
- Execution delay.
- Partial fills.
- Order rejection.
- Brokerage and other charges.
- Liquidity limitations.
- Circuit conditions where relevant.

A paper fill at the last traded price should not automatically be considered realistic.

## 12.5 Failure Scenarios

Test:

- Market data disconnection.
- Stale market data.
- News provider outage.
- Duplicate news.
- Incorrect stock mapping.
- LLM timeout.
- LLM malformed response.
- Broker API failure.
- Duplicate order submission.
- Partial execution.
- Database failure.
- Redis failure.
- Process restart with open positions.
- Risk limit breach.

---

# 13. Important Business and Risk Rules

1. No trade without a valid strategy signal.
2. No trade without portfolio allocation availability.
3. No trade without final risk approval.
4. No duplicate order for the same trading intent.
5. No new entry when required market data is stale.
6. No unrestricted LLM-generated broker actions.
7. Breaking news must pass source and event validation.
8. Existing positions must be monitored independently of new trade evaluation.
9. All orders must be reconciled with broker state.
10. Daily loss and exposure limits must be enforced.
11. Emergency kill switch must prevent new entries.
12. Open positions must continue to be monitored even when new entries are disabled.
13. Every trade decision must be auditable.
14. Strategy changes must be versioned and tested before production use.

---

# 14. Key Architectural Decisions

| Decision                  | Initial Approach                                   |
| ------------------------- | -------------------------------------------------- |
| Overall architecture      | Modular monolith                                   |
| Broker                    | Zerodha Kite Connect                               |
| Market data               | Evaluate TrueData and DalalOS                      |
| Fundamental data          | Screener.in and supported sources                  |
| News                      | RSS, news APIs, exchange and company announcements |
| AI                        | LLM-assisted analysis                              |
| MCP                       | Controlled tool integration                        |
| Capital allocation        | Portfolio Intelligence                             |
| Final trade authorization | Deterministic Risk Management                      |
| Execution                 | Dedicated broker adapter                           |
| Testing                   | Unit, integration, replay and paper trading        |
| Deployment                | Docker-based                                       |
| Microservices             | Introduce only when justified                      |

---

# 15. Open Decisions and Items Requiring Research

The following decisions should be finalized before implementation of the corresponding integrations.

- Final market data provider and subscription.
- Market data provider coverage and WebSocket limits.
- Historical market data availability.
- Fundamental data source and licensing.
- News API provider and latency.
- Exchange announcement ingestion mechanism.
- News source reliability policy.
- Company-to-symbol mapping strategy.
- AI model and hosting strategy.
- MCP server deployment boundaries.
- Broker API limitations and subscription requirements.
- Data retention requirements.
- Capital allocation policy.
- Initial strategy selection.
- Trading session and order type policies.
- Applicable broker, exchange and regulatory requirements.

Do not assume that an RSS feed or news API provides guaranteed immediate access to every market-moving announcement. Measure source latency and coverage.

---

# 16. MVP Definition of Done

The first usable version should demonstrate the following:

- [ ] Market data can be received and normalized.
- [ ] Eligible stocks can be selected.
- [ ] Technical indicators can be calculated correctly.
- [ ] At least one strategy can generate a structured signal.
- [ ] News can be ingested and mapped to a company.
- [ ] Breaking news can trigger a decision review.
- [ ] Portfolio capital and sector limits can be calculated.
- [ ] Capital can be reserved without duplication.
- [ ] Risk Management can approve or reject a trade.
- [ ] Paper orders can be created and reconciled.
- [ ] Open positions can be monitored.
- [ ] News events can trigger position risk reviews.
- [ ] P&L and execution costs can be calculated.
- [ ] Every decision and order can be audited.
- [ ] Critical failure scenarios have automated tests.
- [ ] System can recover safely after process restart.

Live trading should remain disabled until the required operational, testing and risk-readiness criteria are met.

---

# 17. Final Architecture Philosophy

BharatStock AI should not be designed as an LLM that watches stocks and places orders.

It should be designed as a controlled trading platform where:

- Data providers supply information.
- Fundamental Analysis identifies eligible companies.
- Technical Analysis identifies market conditions.
- Strategy Engine generates trade proposals.
- News Intelligence identifies material events.
- Portfolio Intelligence manages capital and exposure.
- Decision Validation evaluates the opportunity.
- Risk Management protects capital.
- Execution Service communicates with the broker.
- Position Monitoring manages existing trades.
- Post-Trade Analytics measures actual outcomes.

The most important objective is not to maximize trading activity.

It is to make disciplined, explainable and risk-controlled decisions, and to establish through measurable evidence whether the strategies have a sustainable edge.

**BharatStock AI – Intelligent Analysis. Disciplined Allocation. Controlled Execution.**
