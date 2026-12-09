import { OperatorSubscriber } from "rxlike";
new OperatorSubscriber((value: string) => console.log("SHADOW", value)).next("hi");
