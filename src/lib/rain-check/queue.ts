/** A queue that gives the lowest key first, and among equal keys the one that waited longest. */
export class Queue {
  keys: number[] = [];
  order: number[] = [];
  items: number[] = [];
  count = 0;
  get length() {
    return this.keys.length;
  }
  less(a: number, b: number) {
    return (
      this.keys[a] < this.keys[b] ||
      (this.keys[a] === this.keys[b] && this.order[a] < this.order[b])
    );
  }
  swap(a: number, b: number) {
    for (const l of [this.keys, this.order, this.items]) {
      const k = l[a];
      l[a] = l[b];
      l[b] = k;
    }
  }
  push(key: number, item: number) {
    this.keys.push(key);
    this.order.push(this.count++);
    this.items.push(item);
    let i = this.keys.length - 1;
    while (i) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.items[0];
    const last = this.keys.length - 1;
    this.swap(0, last);
    this.keys.pop();
    this.order.pop();
    this.items.pop();
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      if (l >= last) break;
      const c = l + 1 < last && this.less(l + 1, l) ? l + 1 : l;
      if (!this.less(c, i)) break;
      this.swap(i, c);
      i = c;
    }
    return top;
  }
}
