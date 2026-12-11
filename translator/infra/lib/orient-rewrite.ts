// TEMPORARY: CloudFront Function source for the re:Orient photo orientation tool at /orient/.
// Remove together with the tool, see translator/PHOTO_ORIENT_TOOL.md.
export const ORIENT_REWRITE_CODE = `function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/orient') return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: '/orient/' } } };
  if (uri.indexOf('/orient/') !== 0) return request;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) request.uri = '/orient/index.html';
  return request;
}`;
