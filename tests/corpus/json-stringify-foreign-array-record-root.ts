// The same foreign element reached through a record field's typed array:
// the static writer for the record walks the array and serializes the
// foreign value through its own toJSON hook, matching Node.
class Card {
  number = "4111 1111 1111 1111";
  get toJSON(): () => { number: string } {
    return () => ({ number: "****" });
  }
}
const words: string[] = ["a"];
(words as unknown[]).push(new Card());
const box = { items: words, n: 1 };
const text = JSON.stringify(box);
console.log(text);
