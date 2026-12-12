declare module 'qrcode' {
  export function toBuffer(data: string | URL, options?: toBufferOptions): Promise<Buffer>;
  export function toString(data: string | URL, options?: toStringOptions): Promise<string>;
  export enum ErrorCorrectionLevel { L = 'L', M = 'M', Q = 'Q', H = 'H' };
  export type Render = 'canvas' | 'svg' | 'html' | 'terminal';
  export interface toBufferOptions {
    errorCorrectionLevel?: ErrorCorrectionLevel | "L" | "M" | "Q" | "H";
    margin?: number;
    scale?: number;
    width?: number;
    height?: number;
    color?: { dark: string; light: string };
  }
  export interface toStringOptions {
    type?: Render;
    errorCorrectionLevel?: ErrorCorrectionLevel | "L" | "M" | "Q" | "H";
    margin?: number;
    width?: number;
    height?: number;
    color?: { dark: string; light: string };
    ecm?: boolean;
  }
}
