// gaxios (google-auth-library's HTTP client) imports this for every request it sends.
// Node's own fetch does the work. It follows the fetch standard, which drops
// Authorization and Cookie when a redirect leaves the origin; another port of the same
// host is another origin.
//
// The built-in fetch cannot take a node http(s) Agent, which gaxios sets for a proxy
// (HTTPS_PROXY) or a client certificate. Ignoring one would quietly send the request
// around the proxy or without the certificate, so the request is refused instead. A
// proxy agent is the exception when Node applies the proxy environment itself.
function nodeAppliesEnvProxy() {
  return (
    process.env.NODE_USE_ENV_PROXY === "1" ||
    process.execArgv.includes("--use-env-proxy") ||
    /(^|\s)--use-env-proxy(\s|$)/.test(process.env.NODE_OPTIONS ?? "")
  );
}

function fetch(input, init) {
  const agent = init?.agent;
  if (agent != null && !(agent.proxy && nodeAppliesEnvProxy())) {
    return Promise.reject(
      new TypeError(
        agent.proxy
          ? "node-fetch stand-in: the built-in fetch takes no proxy agent. Start Node with NODE_USE_ENV_PROXY=1 so it applies HTTPS_PROXY itself."
          : "node-fetch stand-in: the built-in fetch takes no custom agent (client certificates are not supported).",
      ),
    );
  }
  return globalThis.fetch(input, init);
}

module.exports = fetch;
module.exports.default = fetch;
module.exports.Headers = globalThis.Headers;
module.exports.Request = globalThis.Request;
module.exports.Response = globalThis.Response;
