/// <reference lib="dom" />
export declare function onInput(callback: (event: InputEvent) => void): void;
export declare function onKey(callback: (event: KeyboardEvent) => void): void;
export declare function onMouse(callback: (event: MouseEvent) => void): void;
export declare function onUi(callback: (event: UIEvent) => void): void;
export declare function onTarget(callback: (event: InputEvent) => string): string;
