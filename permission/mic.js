document.getElementById('allow').addEventListener('click', async () => {
  const result = document.getElementById('result');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    result.textContent = 'Done. You can close this tab and press Start in the side panel again.';
  } catch (e) {
    result.textContent = `Chrome blocked the microphone (${e.name}). Click the icon at the right of the address bar to allow it, then try again.`;
  }
});
