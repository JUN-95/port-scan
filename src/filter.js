'use strict';

function filterListeners(listeners, options = {}) {
  const port = options.port;
  const name = typeof options.name === 'string' ? options.name.toLowerCase() : null;
  return (listeners || []).filter((listener) => {
    if (port !== undefined && port !== null && listener.port !== Number(port)) return false;
    if (name && !String(listener.process || '').toLowerCase().includes(name)) return false;
    return true;
  });
}

module.exports = { filterListeners };
