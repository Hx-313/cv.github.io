/* Blank starter model. Personal CV content is loaded after authentication. */
function createDefaultResume() {
  return {
    name: "",
    title: "",
    phone: "",
    email: "",
    location: "",
    links: [],
    summary: "",
    jobs: [],
    edu: [],
    projects: [],
    skills: [],
    certs: [],
    refs: [],
    sectionTitles: {
      projects: "Highlighted Projects",
      certs: "Certifications"
    }
  };
}

var D = createDefaultResume();
