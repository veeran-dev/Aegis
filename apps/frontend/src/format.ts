const priceFormat = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const timeFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

export const price = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? '—' : priceFormat.format(value);
export const time = (value: string | number | null | undefined) => {
  if (value == null) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : timeFormat.format(date);
};
const dateTimeFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
export const dateTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : dateTimeFormat.format(date);
};
export const quantity = (value: number | null | undefined) =>
  value == null ? '—' : new Intl.NumberFormat('en-IN').format(value);
