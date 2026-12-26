declare module 'foliate-js/view.js' {
  export interface FoliateSection {
    id?: string;
    load?: () => Promise<string | Document>;
    createDocument?: () => Promise<Document>;
  }

  export interface FoliateTocItem {
    label?: string;
    href?: string;
  }

  export interface FoliateBook {
    sections?: FoliateSection[];
    toc?: FoliateTocItem[];
    destroy?: () => void;
  }

  export function makeBook(file: File | string): Promise<FoliateBook>;
}
