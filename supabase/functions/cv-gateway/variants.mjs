/* Role CV rules shared by the gateway (Deno) and the Node tests: input validation and the
   per-section merge used when migrating a role CV into the base. */
export const MAX_VARIANT_NAME_LENGTH = 60;
export const MAX_VARIANTS = 20;

/* Each migratable section and the resume fields it owns. A section title travels with its section. */
export const CV_SECTIONS = Object.freeze({
  header: ["name", "title", "phone", "email", "location", "links"],
  summary: ["summary"],
  jobs: ["jobs"],
  edu: ["edu"],
  projects: ["projects", "sectionTitles.projects"],
  skills: ["skills"],
  certs: ["certs", "sectionTitles.certs"],
  refs: ["refs"],
});

const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function variantName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= MAX_VARIANT_NAME_LENGTH ? name : null;
}

export function isRecordId(value) {
  return typeof value === "string" && RECORD_ID.test(value);
}

export function migrationSections(value) {
  if (!Array.isArray(value) || !value.length) return null;
  if (!value.every((section) => Object.hasOwn(CV_SECTIONS, section))) return null;
  return Object.keys(CV_SECTIONS).filter((section) => value.includes(section));
}

export function mergeSections(baseDocument, variantDocument, sections) {
  const merged = structuredClone(baseDocument);
  const source = variantDocument.resume ?? {};
  merged.resume.sectionTitles = { ...(merged.resume.sectionTitles ?? {}) };
  for (const section of sections) {
    for (const field of CV_SECTIONS[section]) {
      const [key, child] = field.split(".");
      if (child) merged.resume[key][child] = source[key]?.[child];
      else merged.resume[key] = structuredClone(source[key]);
    }
  }
  return merged;
}
