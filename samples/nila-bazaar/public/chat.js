const box = document.querySelector("#chat");
document.querySelector("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = event.target.message.value;
  const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
  const { reply } = await response.json();
  box.innerHTML += "<p>" + reply + "</p>";
});
