"""Generate independent phase-two checks using the complete workbook and pandas DTA I/O."""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import f, t

ROOT = Path(__file__).resolve().parent / "fixtures"

if len(sys.argv) > 1:
    with pd.io.stata.StataReader(sys.argv[1]) as reader:
        data = reader.read(convert_categoricals=False)
        assert data["id"].tolist() == [1, 2, 3]
        assert data.loc[0, "note"] == "中国"
        assert pd.isna(data.loc[1, "x"])
        np.testing.assert_allclose(data["x"].dropna(), [1.25, -0.5])
        assert reader.variable_labels()["x"] == "数值标签"
        assert reader.value_labels()["id"] == {1: "一", 2: "二", 3: "三"}
    print("App DTA 118 independently decoded by pandas.")
    raise SystemExit

values = pd.read_excel(ROOT / "indonesia-bop-2015-2024.xlsx").to_numpy()
year, y, goods, services = values[:, [0, 1, 2, 5]].T
x = np.column_stack((goods, services, np.ones(len(y))))
beta, *_ = np.linalg.lstsq(x, y, rcond=None)
bread = np.linalg.inv(x.T @ x)
errors = y - x @ beta
df = len(y) - x.shape[1]
mse = errors @ errors / df
hat = np.einsum("ij,jk,ik->i", x, bread, x)
stdp = np.sqrt(hat * mse)


def result(kind, cov):
    se = np.sqrt(np.diag(cov))
    statistic = beta[:-1] @ np.linalg.solve(cov[:-1, :-1], beta[:-1]) / 2
    critical = t.ppf(.975, df)
    return dict(kind=kind, coefficients=beta.tolist(), covariance=cov.tolist(),
                standardErrors=se.tolist(), pValues=(2 * t.sf(abs(beta / se), df)).tolist(),
                intervals=np.column_stack((beta - critical * se, beta + critical * se)).tolist(),
                n=len(y), df=df, statistic=statistic, p=f.sf(statistic, 2, df))


references = []
for n in (1, 2):
    score = x * (errors / (1 - hat) ** (n / 2))[:, None]
    references.append(result("hc" + str(n + 1), bread @ score.T @ score @ bread))

factor = (year < 2020).astype(int)
terms = np.column_stack((1 - factor, goods, (1 - factor) * goods, np.ones(len(y))))
factor_coefficients, *_ = np.linalg.lstsq(terms, y, rcond=None)
ref = dict(stdp=stdp.tolist(), stdf=np.sqrt(stdp**2 + mse).tolist(), hc=references,
           factor=factor_coefficients.tolist(), corr=np.corrcoef(y, goods)[0, 1])
(ROOT / "phase2-reference.json").write_text(json.dumps(ref, indent=2, allow_nan=False) + "\n")

fixture = pd.DataFrame(dict(id=np.array([1, 2, 3], dtype="int8"), x=np.array([1.25, np.nan, -.5]),
                            note=["中国", "", "é"], f=np.array([5.5, -2, 0], dtype="float32")))
fixture.to_stata(ROOT / "phase2-pandas-118.dta", version=118, write_index=False,
                 variable_labels=dict(x="数值标签"),
                 value_labels=dict(id={1: "一", 2: "二", 3: "三"}),
                 time_stamp=pd.Timestamp("2024-01-01").to_pydatetime())
