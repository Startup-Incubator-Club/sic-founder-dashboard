/** Stands in for a page while the server builds it, so a click answers right away. */
export function PageLoading() {
  return (
    <div className="loading" role="status">
      <p>Loading</p>
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}
