const originPrefix = "--openfront-origin=";
const usernamePrefix = "--openfront-username=";
const origin = process.argv.find((arg) => arg.startsWith(originPrefix))?.slice(originPrefix.length);
const username = process.argv.find((arg) => arg.startsWith(usernamePrefix))?.slice(usernamePrefix.length);

if (process.isMainFrame && window.location.origin === origin && username) {
  localStorage.setItem("username", username);
  localStorage.setItem("usernameIsGenerated", "false");
}
