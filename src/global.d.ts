declare module "*.css";
declare module "*.wasm";

declare module "*.svg" {
  const markup: string;
  export default markup;
}
