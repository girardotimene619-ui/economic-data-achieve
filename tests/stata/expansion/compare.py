"""Classify all 240 browser traces using independently generated references."""
import argparse
import gzip
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

from reference import REF, primitive, X, y

HERE = Path(__file__).parent
ABS_TOL = 2e-9
REL_TOL = 2e-7
DEPENDENCIES = {
    3:[2], 4:[2], 5:[2], 6:[2], 7:[2], 8:[2], 10:[9],
    22:[21], 23:[21,22], 24:[21,22], 25:[21,22], 26:[21,22], 27:[21,22], 28:[21,22],
    29:[21,22], 30:[29], 31:[30], 43:[42], 52:[51], 53:[52], 55:[54], 56:[55],
    57:[50,53,54,56], 58:[57], 85:[84], 86:[84], 87:[86], 88:[85], 89:[85], 90:[84],
    92:[91], 94:[93], 95:[93], 98:[97], 99:[97], 100:[97],
    109:[108], 110:[108], 111:[108], 112:[108], 136:[135], 139:[138],
    142:[141], 143:[141], 144:[141], 145:[141], 146:[141], 147:[141], 148:[141], 149:[141],
    153:[152], 154:[152], 156:[155],
    166:[165], 167:[165], 168:[165], 169:[165], 170:[165], 171:[165], 172:[165],
    182:[181], 183:[181], 184:[181], 189:[188], 190:[188], 194:[193], 195:[193], 196:[193], 198:[197],
    203:[202], 205:[204], 208:[207], 210:[209], 211:[210], 212:[209], 213:[209],
    214:[209], 215:[209], 217:[216], 218:[217], 219:[216], 226:[225], 228:[227], 229:[227], 230:[227],
    233:[232], 234:[232], 238:[237],
}


def friendly(value):
    if isinstance(value, dict):
        if value.keys() == {"missing"}:
            return "." + chr(96 + value["missing"])
        return {key: friendly(child) for key, child in value.items()}
    if isinstance(value, list):
        return [friendly(child) for child in value]
    return value


def like(expected, actual):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(key in actual and like(v, actual[key]) for key, v in expected.items())
    if isinstance(expected, list):
        return isinstance(actual, list) and len(expected) == len(actual) and all(like(x, y) for x, y in zip(expected, actual))
    if isinstance(expected, (float, int)) and not isinstance(expected, bool):
        return isinstance(actual, (float, int)) and not isinstance(actual, bool) and math.isclose(
            expected, actual, abs_tol=ABS_TOL, rel_tol=REL_TOL)
    return expected == actual


def errors(trace):
    if not trace:
        return []
    reply = trace["reply"]
    if reply["kind"] == "error":
        return [reply["message"]]
    return [entry["error"] for entry in reply["entries"] if "error" in entry]


def read_binary(path):
    with pd.io.stata.StataReader(path, convert_categoricals=False, convert_missing=True) as reader:
        data = reader.read()
        out = {column: [item.string if isinstance(item, pd.io.stata.StataMissingValue) and item.string != "." else
                        None if isinstance(item, pd.io.stata.StataMissingValue) else item for item in data[column]]
               for column in data.columns}
        definitions = reader.value_labels()
        labels = {column: {str(key): value for key,value in definitions[name].items()}
                  for column,name in zip(data.columns, reader._lbllist) if name}
        return primitive({**out, "columns": list(data.columns), "label": reader.data_label, "labels": labels})


def resolve(root, record, check):
    source, path = check["source"], check["path"]
    if source == "record":
        obj = record
    elif source == "file":
        obj = read_binary(root / record["download"])
    else:
        trace = record[source]
        if path == "error":
            return " / ".join(errors(trace))
        reply = trace["reply"]
        if path.startswith("summary."):
            obj = {"summary": dict(reply["stats"])}
            obj["summary"]["variables"] = {item["name"]:item for item in obj["summary"]["variables"]}
        else:
            assert not errors(trace), errors(trace)
            entries = [result for entry in reply["entries"] for result in entry.get("results", [])]
            obj = friendly(entries[check.get("index", -1)])
            if path.startswith("column:"):
                index = obj["headers"].index(path.split(":", 1)[1])
                return [row[index] for row in obj["rows"]]
    for key in path.split("."):
        obj = obj[int(key)] if isinstance(obj, list) else obj[key]
    return obj


def check_bootstrap(actual, check, identifier, records):
    if not like(check["expected"],actual):
        return False
    estimates=[]
    trials=actual["trials"]
    if len(trials)!=40:
        return False
    for trial in trials:
        candidates=np.asarray(trial["observations"])-1
        if len(candidates)!=len(y) or np.min(candidates)<0 or np.max(candidates)>=len(y):
            return False
        design=X[candidates]
        if np.linalg.matrix_rank(design)<X.shape[1]:
            if "error" not in trial:
                return False
        else:
            independent=np.linalg.lstsq(design,y[candidates],rcond=None)[0][check["coeffindex"]]
            if not like([independent],trial.get("coefficients")):
                return False
            estimates.append(independent)
    sd=np.std(estimates,ddof=1)
    if not like(dict(standardErrors=[sd],covariance=[[sd**2]],successful=len(estimates),failed=40-len(estimates)),actual):
        return False
    if identifier in {"T238","T240"}:
        baseline=resolve(Path("."),records["T237"],check)
        same=[t["observations"] for t in actual["trials"]]==[t["observations"] for t in baseline["trials"]]
        return same and like(baseline,actual) if identifier=="T238" else not same
    return True


def evaluate(root, records):
    outcomes = {}
    for spec in json.loads((HERE / "manifest.json").read_text()):
        identifier = spec["id"]
        record = records.get(identifier, {})
        checks = primitive(REF.get(identifier, []))
        problems = []
        messages = errors(record.get("actual"))
        prep = record.get("preparation") or {}
        setup = [message for trace in prep.get("commands", []) for message in errors(trace)]
        if prep.get("error"):
            setup.append(prep["error"])
        expected_error = any(check["path"] == "error" and check["source"] == "actual" for check in checks)
        deps = [f"T{dep:03}" for dep in DEPENDENCIES.get(int(identifier[1:]), [])
                if outcomes[f"T{dep:03}"]["status"] in {"BLOCKED", "FAIL", "UNIMPLEMENTED", "UNRUN"}]
        if not record.get("actual") or record.get("environmentError") or setup or errors(record.get("reset")):
            status = "UNRUN" if not record.get("actual") and not setup else "BLOCKED"
            problems.extend(setup + [record.get("environmentError") or "浏览器准备或取证未完成。"])
        elif deps:
            status = "BLOCKED"
            problems.append("依赖 " + "、".join(deps))
        elif messages and not expected_error:
            status = "UNIMPLEMENTED" if all(any(word in error for word in
                ("不支持", "暂未", "尚未", "当前仅支持", "当前兼容范围", "无法识别语法"))
                for error in messages) else "FAIL"
        elif not checks:
            status = "REFERENCE_PENDING"
            problems.append("保存了网站输出，独立数值或完整语义对照尚未覆盖。")
        else:
            for check in checks:
                try:
                    expected = check["expected"]
                    try:
                        actual = resolve(root, record, check)
                    except KeyError:
                        if check.get("absent"):
                            continue
                        raise
                    matched = check_bootstrap(actual,check,identifier,records) if check.get("bootstrap") else (
                        expected in actual if check.get("contains") or check["path"] == "error" else like(expected, actual))
                    if "rtol" in check and actual is not None:
                        matched = math.isclose(actual, expected, rel_tol=check["rtol"], abs_tol=check["atol"])
                    matched = matched and not check.get("absent")
                    if not matched:
                        problems.append({"path": check["source"] + "." + check["path"], "expected": expected, "actual": actual})
                except (KeyError, ValueError, IndexError, OSError, AssertionError) as exc:
                    problems.append(check["source"] + "." + check["path"] + " 无可比证据 " + str(exc))
            status = "FAIL" if problems else "PASS"
        outcomes[identifier] = {"status": status, "observed_errors": messages, "checks": len(checks),
                                "problems": problems, "submitted": bool(record.get("actual"))}
    return outcomes


def read_logs(root):
    data = []
    for log in sorted([*root.glob("batch-*.json"), *root.glob("batch-*.json.gz")]):
        source = gzip.open(log, "rt", encoding="utf-8") if log.suffix == ".gz" else log.open(encoding="utf-8")
        with source:
            data.extend(json.load(source))
    if len({record["id"] for record in data}) != len(data):
        raise ValueError("Duplicate browser test IDs")
    return {record["id"]: record for record in data}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("logs", type=Path)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--assert-all", action="store_true", help="fail unless all 240 cases pass")
    args = parser.parse_args()
    records = read_logs(args.logs)
    outcomes = evaluate(args.logs, records)
    for identifier, outcome in outcomes.items():
        if outcome["status"] in {"FAIL", "BLOCKED", "UNRUN"}:
            detail = outcome["problems"] or outcome["observed_errors"]
            print(identifier, outcome["status"], str(detail)[:450])
    counts = dict(Counter(outcome["status"] for outcome in outcomes.values()))
    print("submitted", sum(x["submitted"] for x in outcomes.values()), "/ 240", counts)
    if args.json:
        args.json.write_text(json.dumps({"counts": counts, "outcomes": outcomes,
            "hashes": {item.name:sha256(item.read_bytes()).hexdigest() for item in sorted(args.logs.glob("*")) if item.is_file()},
            "tolerance": {"absolute":ABS_TOL,"relative":REL_TOL}}, ensure_ascii=False, indent=2) + "\n")
    if args.assert_all and counts.get("PASS") != 240:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
