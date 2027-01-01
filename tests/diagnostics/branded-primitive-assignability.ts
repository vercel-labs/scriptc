// SC0001: a brand erases to its primitive at run time, but the checker still
// decides which values it admits. A plain primitive, another brand, a class
// brand, and a primitive with optional metadata are not assignable to it.
type Brand<B> = string & { brand: B };
type UserId = Brand<"UserId">;
type Email = Brand<"Email">;
type Title = string & { title?: string };
type Meters = number & { unit: string };
class AccountBrand {
  private readonly account = true;
}
class OrderBrand {
  private readonly order = true;
}
type AccountId = string & AccountBrand;
type OrderId = string & OrderBrand;

function open(id: UserId): string {
  return id;
}
function close(id: AccountId): string {
  return id;
}
const title: Title = "plain";
const ids: Set<UserId> = new Set(["ada" as UserId]);

console.log(open("ada"));
console.log(open("ada" as Email));
console.log(open(title));
console.log(ids.has("ada"));
const width: Meters = 2;
console.log(width);
console.log(close("ord-1" as OrderId));
// The cast admits the value, and these report nothing.
console.log(open("ada" as UserId), ids.has("ada" as UserId), close("acc-1" as AccountId));
