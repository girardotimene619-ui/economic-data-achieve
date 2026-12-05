"""Independent NumPy/SciPy baselines for the audit fixes. No Stata execution."""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import linalg, optimize, special, stats

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def regress(x, y):
    b = np.linalg.lstsq(x, y, rcond=None)[0]
    return b, y - x @ b, np.linalg.inv(x.T @ x)


def score_cov(x, e, bread, groups=None):
    scores = x * e[:, None]
    n, k = x.shape
    if groups is None:
        adjust = n / (n - k)
    else:
        unique = np.unique(groups)
        scores = np.array([scores[groups == g].sum(axis=0) for g in unique])
        adjust = len(unique) / (len(unique) - 1) * (n - 1) / (n - k)
    return adjust * bread @ scores.T @ scores @ bread


def random_effects(x, y, ids, clusters):
    panels, indices, counts = np.unique(ids, return_inverse=True, return_counts=True)
    k = x.shape[1]
    gx = np.array([x[ids == g].mean(axis=0) for g in panels])
    gy = np.array([y[ids == g].mean() for g in panels])
    _, e, _ = regress(x - gx[indices] + x.mean(axis=0), y - gy[indices] + y.mean())
    sigma_e = e @ e / (len(y) - len(panels) - k + 1)
    _, e, _ = regress(gx, gy)
    sigma_u = max(0, e @ e / (len(panels) - k) - sigma_e * (1 / counts).mean())
    theta = 1 - np.sqrt(sigma_e / (counts * sigma_u + sigma_e))
    design = x - theta[indices, None] * gx[indices]
    outcome = y - theta[indices] * gy[indices]
    beta, residual, bread = regress(design, outcome)
    covariance = score_cov(design, residual, bread, clusters)
    se = np.sqrt(covariance.diagonal())
    wald = beta[:-1] @ np.linalg.solve(covariance[:-1, :-1], beta[:-1])
    return dict(coefficients=beta, covariance=covariance, standardErrors=se,
                pValues=2 * stats.norm.sf(abs(beta / se)), intervals=beta[:, None] + se[:, None] * stats.norm.ppf([.025, .975]),
                statistic=wald, p=stats.chi2.sf(wald, k - 1), n=len(y), clusters=len(np.unique(clusters)),
                sigmaE=np.sqrt(sigma_e), sigmaU=np.sqrt(sigma_u))


def iv_stage(control, instruments, y, cluster=None, robust=False):
    z = np.column_stack([control, instruments])
    n, k = z.shape
    q = instruments.shape[1]
    dfr = n-k if cluster is None else len(np.unique(cluster))-1
    es, fs = [], []
    rows = []
    for target in y.T:
        b, e, bread = regress(z, target)
        restricted = regress(control, target)[1]
        se2 = e @ e
        r2 = 1 - se2 / np.sum((target - target.mean())**2)
        partial = 1 - se2 / (restricted @ restricted)
        cov = score_cov(z, e, bread, cluster) if robust else bread * se2 / (n-k)
        joint = b[-q:] @ np.linalg.solve(cov[-q:, -q:], b[-q:]) / q
        rows.append([r2, 1-(1-r2)*(n-1)/(n-k), partial, joint, q, dfr, stats.f.sf(joint, q, dfr)])
        es.append(e)
        fs.append(z @ b)
    prediction = np.column_stack(fs)
    shea = []
    for j in range(y.shape[1]):
        residual = regress(np.column_stack([control, np.delete(y, j, axis=1)]), y[:, j])[1]
        fit_res = regress(np.column_stack([control, np.delete(prediction, j, axis=1)]), prediction[:, j])[1]
        value = np.corrcoef(residual, fit_res)[0, 1] ** 2
        shea.append([value, 1-(1-value)*(n-1)/(n-k+1)])
    errors = np.column_stack(es)
    fitted_partial = prediction - control @ np.linalg.lstsq(control, prediction, rcond=None)[0]
    mineig = linalg.eigvalsh(fitted_partial.T @ fitted_partial / q, errors.T @ errors / (n-k))[0]
    return dict(single=rows, multi=shea, mineig=mineig)


workbook = pd.read_excel(FIXTURES / "indonesia-bop-2015-2024.xlsx").to_numpy()
year, account, goods, credit, _, services = workbook[:, :6].T
data = pd.read_csv(FIXTURES / "synthetic-panel.csv")
x = np.column_stack([data.x, np.ones(len(data))])
panels = data.id.to_numpy()
panel = random_effects(x, data.y.to_numpy(), panels, panels)
coarser = random_effects(x, data.y.to_numpy(), panels, (panels + 1) // 2)

control = np.column_stack([services, np.ones(len(year))])
instr = year[:, None]
z = np.column_stack([control, instr])
x = np.column_stack([goods, control])
projected = z @ np.linalg.lstsq(z, x, rcond=None)[0]
beta = np.linalg.lstsq(projected, account, rcond=None)[0]
balance = dict(residual=account-x@beta, plain=iv_stage(control, instr, goods[:, None]),
               robust=iv_stage(control, instr, goods[:, None], robust=True),
               cluster=iv_stage(control, instr, goods[:, None], (year-2015)//2, True),
               multi=iv_stage(np.ones((len(year), 1)), np.column_stack([year, credit, workbook[:, 7]]), np.column_stack([goods, services])))
factor = (year >= 2020).astype(float)
t = year - 2019.5
linear_x = np.column_stack([factor, t, factor*t, np.ones(len(t))])
lin_beta, lin_err, lin_bread = regress(linear_x, account)
lin_cov = lin_bread * (lin_err @ lin_err) / (len(t)-4)
linear_jac = np.array([[0, 0, 0, 1], [1, 0, t.mean(), 1], [1, 0, t.mean(), 0], [0, 1, factor.mean(), 0]])
linear = dict(estimates=linear_jac@lin_beta, jacobian=linear_jac, covariance=linear_jac@lin_cov@linear_jac.T)

# Moderate, overlapping classes in both factor levels, including a quadratic
# continuous term and a factor-by-continuous interaction.
t = np.tile(np.array([-1.5, -1, -.5, 0., .5, 1., 1.5, 2.]), 4)
factor = np.repeat([0, 1], 16)
y = np.array([0,0,1,0,0,1,1,0, 1,0,0,1,0,1,1,1, 0,1,0,1,1,0,1,0, 0,1,1,0,1,1,0,1])
def features(f, x):
    return np.column_stack([f, x, f*x, x*x, np.ones(len(x))])

xx = features(factor,t)
groups = [(year-2015)//4 == i for i in range(3)]
groups = [account[group] for group in groups]
n = len(account)
anova = stats.f_oneway(*groups)
bartlett = stats.bartlett(*groups)
sums = [sum(len(group)*(group.mean()-account.mean())**2 for group in groups),
        sum(np.sum((group-group.mean())**2) for group in groups)]
ow = dict(N=n, F=anova.statistic, p=anova.pvalue, chi2bart=bartlett.statistic, pBartlett=bartlett.pvalue,
          mss=sums[0], rss=sums[1], df_m=2, df_r=n-3, df_bart=2,
          groups=[[group.mean(),group.std(ddof=1),len(group)] for group in groups])

binary = {}
for method in ('logit', 'probit'):
    cdf = special.expit if method == 'logit' else special.ndtr
    def nll(b):
        eta = xx @ b
        return -np.log(cdf((2*y-1)*eta)).sum()
    sign = 2*y-1
    def score(b):
        eta = sign*(xx@b)
        rate = special.expit(-eta) if method == 'logit' else stats.norm.pdf(eta)/cdf(eta)
        return -(sign*rate) @ xx
    def hessian(b):
        eta = sign*(xx@b)
        if method == 'logit':
            weight = special.expit(eta)*special.expit(-eta)
        else:
            rate = stats.norm.pdf(eta)/cdf(eta)
            weight = rate*(eta+rate)
        return xx.T @ (xx*weight[:,None])
    fit = optimize.minimize(nll, np.zeros(xx.shape[1]), jac=score, hess=hessian, method='trust-exact', options={'gtol':1e-11})
    assert np.linalg.norm(score(fit.x)) < 1e-7
    b = fit.x
    model_cov = np.linalg.inv(hessian(b))
    def effects(coeff):
        predict = lambda f, z: cdf(features(f,z)@coeff)
        def continuous(f, x):
            # Centered finite differences with respect to the original covariate.
            return ((predict(f,x+1e-5)-predict(f,x-1e-5))/2e-5).mean()
        def discrete(x):
            return (predict(np.ones(len(x)),x)-predict(np.zeros(len(x)),x)).mean()
        fixed = np.full_like(t, .5)
        return np.array([discrete(t), continuous(factor, t), discrete(fixed), continuous(factor, fixed)])
    eps = 1e-4
    jac = np.column_stack([(effects(b+eye*eps)-effects(b-eye*eps))/(2*eps) for eye in np.eye(len(b))])
    binary[method] = dict(estimates=effects(b), covariance=jac@model_cov@jac.T, jacobian=jac)

reference = dict(panel=panel, coarser=coarser, iv=balance, linear=linear, binary=binary, oneway=ow)
(FIXTURES / "audit-reference.json").write_text(json.dumps(reference, default=lambda v: v.tolist(), indent=2, allow_nan=False) + "\n")
