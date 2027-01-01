/** Keep the Blob URL alive through decode. An interrupted request must lose its
 * source before revocation, otherwise a fast scroll can race Chromium's loader. */
export function attachThumbnailUrl(img: HTMLImageElement, image: Blob) {
  const url = URL.createObjectURL(image);
  let released = false;
  const detach = () => {
    img.removeEventListener('load', release);
    img.removeEventListener('error', release);
  };
  const release = () => {
    if (released) return;
    released = true;
    detach();
    URL.revokeObjectURL(url);
  };
  img.addEventListener('load', release);
  img.addEventListener('error', release);
  img.src = url;
  return () => {
    detach();
    img.removeAttribute('src');
    // Give the image loader a turn to cancel a pending fetch. Never retain a
    // detached row waiting for an event that may no longer fire.
    if (!released) setTimeout(release, 0);
  };
}
