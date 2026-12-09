import { fileURLToPath } from "node:url";

// The absolute path of a file in the Bridge's `templates/` folder, which the package ships.
export function templatePath(name: string): string {
  return fileURLToPath(new URL(`../../templates/${name}`, import.meta.url));
}
