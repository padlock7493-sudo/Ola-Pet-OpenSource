const api = window.petDesktop.window;
const items = [...document.querySelectorAll("button[data-action]")];
let activated = false;

function activate(action) {
  if (activated) return;
  activated = true;
  void api.petMenuAction(action);
}

for (const button of items) {
  button.addEventListener("click", () => activate(button.dataset.action));
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    activate("dismiss");
    return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
    (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next].focus();
});

void api.getState().then(({ alwaysOnTop, clickThrough, petVisible }) => {
  document.querySelector('[data-action="always-on-top"]').setAttribute("aria-checked", String(alwaysOnTop));
  document.querySelector('[data-action="click-through"]').setAttribute("aria-checked", String(clickThrough));
  document.getElementById("visibilityLabel").textContent = petVisible ? "隐藏熊猫" : "显示熊猫";
  document.querySelector('[data-action="toggle-visible"] .mark').textContent = petVisible ? "−" : "+";
  items[0].focus();
});
