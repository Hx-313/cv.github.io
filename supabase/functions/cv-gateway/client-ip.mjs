export function clientIp(request) {
  const forwarded = request.headers.get("x-forwarded-for");
  const real = request.headers.get("x-real-ip");
  const address = forwarded?.split(",")[0]?.trim() || real || "unknown";
  return address.trim().slice(0, 128) || "unknown";
}
