function requiredInputsMet(operation, values) {
  return operation.fields.every((field) => !field.required || String(values[field.key] ?? "").trim().length > 0);
}

function runsFromButton(operation) {
  return !operation.fields.some((field) => field.required);
}

module.exports = { requiredInputsMet, runsFromButton };
