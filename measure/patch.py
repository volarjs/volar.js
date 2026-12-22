# The change of perf/template-once in the compiled 3.4.4, and a counter of the files that need the second pass in both.
import re, sys
f = sys.argv[1]; patch = sys.argv[2] == 'new'; s = open(f).read()
a = s.index('const getDotValueBindings = '); b = s.index('const getReferencedBindings = ')
old = s[a:b]; print(old)
sig = re.search(r'\((0, )?(\w+\.)computedSet\)', old).group(0); comp = re.search(r'\((0, )?(\w+\.)computed\)', old).group(0)
new = f'''const getFirstPass = {comp}(() => {{
        const template = generateTemplatePass(new Set());
        const style = generateStylePass(new Set());
        const dotValueBindings = new Set([...template?.dotValueAccesses ?? [], ...style?.dotValueAccesses ?? []]);
        return dotValueBindings.size ? {{ dotValueBindings }} : {{ dotValueBindings, template, style }};
    }});
    const getDotValueBindings = {sig}(() => getFirstPass().dotValueBindings);
    const getGeneratedTemplate = {comp}(() => {{ const d = getDotValueBindings(); if (d.size) globalThis.__second++; return d.size ? generateTemplatePass(d) : getFirstPass().template; }});
    const getGeneratedStyle = {comp}(() => {{ const d = getDotValueBindings(); return d.size ? generateStylePass(d) : getFirstPass().style; }});
    '''
if patch: s = s[:a] + new + s[b:]
else: s = s.replace('generateTemplatePass(getDotValueBindings())', '(getDotValueBindings().size && globalThis.__second++, generateTemplatePass(getDotValueBindings()))')
open(f, 'w').write(s)
