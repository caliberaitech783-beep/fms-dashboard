const { loadLocalEnv } = require("../src/lib/loadLocalEnv");
const { getFleetPage } = require("../src/lib/volvoCe/client");

loadLocalEnv();
getFleetPage().then(({ equipment, links }) => {
  console.log(JSON.stringify({ page: 1, machines: equipment.length, morePages: Boolean(links?.next) }));
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
