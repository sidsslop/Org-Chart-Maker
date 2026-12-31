declare module 'd3-flextree' {
  export interface FlexNode<T> {
    data: T;
    x: number;
    y: number;
    depth: number;
    parent: FlexNode<T> | null;
    children?: FlexNode<T>[];
    each(cb: (n: FlexNode<T>) => void): void;
    descendants(): FlexNode<T>[];
  }
  export interface FlexLayout<T> {
    (root: FlexNode<T>): FlexNode<T>;
    hierarchy(data: T, children?: (d: T) => T[] | undefined): FlexNode<T>;
  }
  export function flextree<T>(opts: {
    nodeSize: (n: FlexNode<T>) => [number, number];
    spacing?: number | ((a: FlexNode<T>, b: FlexNode<T>) => number);
    children?: (d: T) => T[] | undefined;
  }): FlexLayout<T>;
}
