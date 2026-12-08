type ResumeRow = Record<string, unknown>;

function record(value: unknown): ResumeRow | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ResumeRow : null;
}

function text(value: unknown, max = 12_000) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function rows(value: unknown, fields: string[]) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 250).flatMap((item) => {
    const source = record(item);
    if (!source) return [];
    const result: ResumeRow = {};
    for (const field of fields) result[field] = text(source[field], field === "url" ? 2048 : 12_000);
    if (Array.isArray(source.bullets)) result.bullets = source.bullets.slice(0, 1000).map((bullet) => text(bullet));
    if (source.format === "bullets" || source.format === "paragraph" || source.format === "both") result.format = source.format;
    return [result];
  });
}

export function publicCvDocument(value: unknown) {
  const document = record(value);
  const resume = record(document?.resume);
  if (document?.version !== 1 || !resume) throw new Error("Unsupported CV document format");
  const sectionTitles = record(resume.sectionTitles);
  return {
    version: 1,
    density: ["normal", "compact", "relaxed"].includes(String(document.density)) ? document.density : "normal",
    resume: {
      name: text(resume.name, 300),
      title: text(resume.title, 300),
      phone: text(resume.phone, 100),
      email: text(resume.email, 320),
      location: text(resume.location, 300),
      links: rows(resume.links, ["label", "url"]),
      summary: text(resume.summary),
      jobs: rows(resume.jobs, ["title", "company", "date", "desc", "paragraph"]),
      edu: rows(resume.edu, ["degree", "inst", "date", "gpa"]),
      projects: rows(resume.projects, ["name", "desc"]),
      skills: Array.isArray(resume.skills) ? resume.skills.slice(0, 1000).map((skill) => text(skill, 500)) : [],
      certs: rows(resume.certs, ["name", "iss"]),
      refs: rows(resume.refs, ["name", "role", "email", "phone"]),
      sectionTitles: {
        projects: text(sectionTitles?.projects, 60) || "Highlighted Projects",
        certs: text(sectionTitles?.certs, 60) || "Certifications",
      },
    },
  };
}
