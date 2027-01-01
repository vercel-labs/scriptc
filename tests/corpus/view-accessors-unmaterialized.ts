// A class read through a dynamic member keeps Node's getter semantics when
// no runtime consumer materializes the instance: the read dispatches to the
// class property helper, and no checked-view accessor table is involved.
class StyleView {
  get color(): string {
    return "red";
  }
  get width(): string {
    return "10px";
  }
}

const view: any = new StyleView();
console.log(String(view.color), String(view.width));
