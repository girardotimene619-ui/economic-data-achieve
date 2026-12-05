"""Compare the application's unrounded output with files produced by compare.do."""
import argparse
import csv
import json
from pathlib import Path

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--application", type=Path, default=root/"actual-app.json")
parser.add_argument("--stata", type=Path, default=root/"actual-stata.csv")
parser.add_argument("--stata-data", type=Path, default=root/"actual-stata-data.csv")
args = parser.parse_args()
actual = json.loads(args.application.read_text())
abs_tol, rel_tol = 3e-8, 2e-7
mismatches = []
counts = {}
fields = {"coef": "coefficients", "se": "standardErrors", "p_coef": "pValues",
          "interval": "intervals", "cov": "covariance"}
with args.stata.open(newline="") as stream:
    for item in csv.DictReader(stream):
        name, key = item["model"], item["key"]
        counts[name] = counts.get(name, 0) + 1
        reference = item["value"].strip()
        got = actual["models"][name][fields.get(key, key)]
        if int(item["i"]):
            got = got[int(item["i"])-1]
        if int(item["j"]):
            got = got[int(item["j"])-1]
        if reference == ".":
            equal = got is None
        elif key in {"n", "df", "modelDf"}:
            equal = got == float(reference)
        else:
            expected = float(reference)
            equal = got is not None and abs(got - expected) <= abs_tol + rel_tol * abs(expected)
        if not equal:
            mismatches.append(f"{name} {key}[{item['i']},{item['j']}]: {got} vs {reference}")
assert set(counts) == set(actual["models"]), "Model sets differ"
assert all(count > 15 for count in counts.values()), "Incomplete statistical output"
with args.stata_data.open(newline="") as stream:
    reader = csv.reader(stream)
    columns = next(reader)
    assert columns == actual["data"]["variables"], "Variable names or order differ"
    rows = [[None if field in ("", ".") else float(field) for field in row] for row in reader]
assert rows == actual["data"]["rows"], "Transformed observation values or count differ"
if mismatches:
    raise SystemExit("\n".join(mismatches))
print(f"Compared {sum(counts.values())} statistical values across {len(counts)} models and {len(rows)} transformed observations.")
