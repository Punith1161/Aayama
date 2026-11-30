"use client";
import { defineModule } from "@aayama/sdk";
import { MoneyPage } from "./page";
import { BudgetsWidget, MonthSummaryWidget, MoneyToday, RecentWidget } from "./widgets";
import { moneyCapture } from "./capture";

export default defineModule({
  key: "money",
  pages: { money: MoneyPage },
  widgets: {
    "money.month_summary": MonthSummaryWidget,
    "money.budgets": BudgetsWidget,
    "money.recent": RecentWidget,
  },
  Today: MoneyToday,
  quickCapture: [moneyCapture],
});
