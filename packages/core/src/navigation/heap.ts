export interface HeapEntry {
  readonly id: number
  readonly f: number
  readonly h: number
}

/**
 * Deterministic binary min-heap ordered by (f, h, id). Ties never depend on
 * insertion order or host runtime behavior.
 */
export class DeterministicMinHeap {
  private readonly items: HeapEntry[] = []
  private readonly epsilon: number

  constructor(epsilon: number) {
    this.epsilon = epsilon
  }

  get size(): number {
    return this.items.length
  }

  private less(a: HeapEntry, b: HeapEntry): boolean {
    if (Math.abs(a.f - b.f) > this.epsilon) return a.f < b.f
    if (Math.abs(a.h - b.h) > this.epsilon) return a.h < b.h
    return a.id < b.id
  }

  push(entry: HeapEntry): void {
    this.items.push(entry)
    let index = this.items.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      const currentItem = this.items[index]
      const parentItem = this.items[parent]
      if (!currentItem || !parentItem || !this.less(currentItem, parentItem)) break
      this.items[index] = parentItem
      this.items[parent] = currentItem
      index = parent
    }
  }

  pop(): HeapEntry | undefined {
    const top = this.items[0]
    if (top === undefined) return undefined
    const last = this.items.pop()
    if (this.items.length > 0 && last !== undefined) {
      this.items[0] = last
      let index = 0
      const len = this.items.length
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        const smallestItem = this.items[smallest]
        const leftItem = this.items[left]
        const rightItem = this.items[right]
        if (left < len && leftItem && smallestItem && this.less(leftItem, smallestItem)) {
          smallest = left
        }
        const updatedSmallest = this.items[smallest]
        if (right < len && rightItem && updatedSmallest && this.less(rightItem, updatedSmallest)) {
          smallest = right
        }
        if (smallest === index) break
        const swapA = this.items[index]
        const swapB = this.items[smallest]
        if (!swapA || !swapB) break
        this.items[index] = swapB
        this.items[smallest] = swapA
        index = smallest
      }
    }
    return top
  }
}
