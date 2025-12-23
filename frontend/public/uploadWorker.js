self.onmessage = async (e) => {
  const { chunk, chunkIndex, roomId, type, apiEndpoint } = e.data;

  // We create a FormData object to send the blob
  const formData = new FormData();
  formData.append("file", chunk);
  formData.append("chunk_index", chunkIndex);
  formData.append("room_id", roomId);
  formData.append("type", type); // 'video-main' or 'screen-share'

  try {
    const response = await fetch(`${apiEndpoint}/upload-chunk`, {
      method: "POST",
      body: formData,
    });

    if (!response.ok) {
      throw new Error(`Upload failed: ${response.statusText}`);
    }

    const result = await response.json();

    // Notify main thread of success
    self.postMessage({ status: "success", chunkIndex });
  } catch (error) {
    // Notify main thread of failure (you can implement retry logic here)
    self.postMessage({ status: "error", chunkIndex, error: error.message });
  }
};
