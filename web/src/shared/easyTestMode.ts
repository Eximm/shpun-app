// Catalog IDs only. The API independently verifies the signed-in owner and current pair.
type Item = { serviceId:number; userServiceId:number; category:string; status:string; parent?:number|null };
export function easyTestMode(item:Item, mobile:Item|null, enabled=true) {
  if (item.serviceId === 58) return "waiting";
  if (item.serviceId !== 59) return "standard";
  if (!enabled) return "disabled";
  return item.category === "remnawave" && !item.parent && item.status === "active" &&
    mobile?.serviceId === 58 && mobile.parent === item.userServiceId &&
    mobile.category === "remnawave-wl" && mobile.status === "active" ? "easy" : "waiting";
}
