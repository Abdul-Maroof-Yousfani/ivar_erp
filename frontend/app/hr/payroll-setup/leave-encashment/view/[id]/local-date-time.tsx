"use client";

import { useSyncExternalStore } from "react";
import { format } from "date-fns";

const emptySubscribe = () => () => {};

function formatInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  return `${get("day")}-${get("month")}-${get("year")} ${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}`;
}

export function LocalDateTime({ value }: { value: string }) {
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return <span>{value}</span>;
  }

  const text = isClient
    ? format(date, "dd-MMM-yyyy hh:mm a")
    : formatInTimeZone(date, "Asia/Karachi");

  return <span suppressHydrationWarning>{text}</span>;
}
