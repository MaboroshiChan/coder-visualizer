use proc_macro2::TokenStream;
use quote::ToTokens;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read};
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::{
    Expr, File, FnArg, ImplItem, ImplItemFn, Item, ItemFn, ItemImpl, ItemMod, ItemUse, Local,
    Pat, ReturnType, Type, UseTree,
};

#[derive(Deserialize)]
struct BatchInput {
    files: Vec<FileInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileInput {
    node_id: String,
    crate_ident: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchOutput {
    files: Vec<FileAstReport>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileAstReport {
    node_id: String,
    crate_ident: String,
    path: String,
    submodules: Vec<String>,
    imports: Vec<ImportEntry>,
    execution_order: Vec<String>,
    functions: Vec<FunctionAst>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportEntry {
    local_name: String,
    path: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FunctionAst {
    name: String,
    owner_type: Option<String>,
    qual_name: String,
    in_type: String,
    out_type: String,
    start_line: usize,
    end_line: usize,
    calls: Vec<CallSiteAst>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CallSiteAst {
    line: usize,
    /// "call" | "method" | "type_ref"
    kind: &'static str,
    callee: String,
    receiver_type: Option<String>,
    method_name: Option<String>,
    path: Vec<String>,
    code: String,
}

fn tokens_to_compact_string<T: ToTokens>(node: &T) -> String {
    node.to_token_stream()
        .to_string()
        .replace(" :: ", "::")
        .replace(" < ", "<")
        .replace(" >", ">")
        .replace(" , ", ", ")
        .replace(" : ", ": ")
        .replace(" & ", "&")
        .replace(": &", ": &")
        .replace(":&", ": &")
        .replace("& mut ", "&mut ")
        .replace(" <", "<")
}

fn extract_base_type_name(ty: &Type) -> Option<String> {
    match ty {
        Type::Path(tp) => tp.path.segments.last().map(|s| s.ident.to_string()),
        Type::Reference(tr) => extract_base_type_name(&tr.elem),
        Type::Group(tg) => extract_base_type_name(&tg.elem),
        Type::Paren(tp) => extract_base_type_name(&tp.elem),
        _ => None,
    }
}

fn extract_pat_ident(pat: &Pat) -> Option<String> {
    match pat {
        Pat::Ident(pi) => Some(pi.ident.to_string()),
        Pat::Type(pt) => extract_pat_ident(&pt.pat),
        Pat::Reference(pr) => extract_pat_ident(&pr.pat),
        _ => None,
    }
}

fn extract_pat_type_and_ident(pat: &Pat) -> Option<(String, String)> {
    if let Pat::Type(pt) = pat {
        if let (Some(ident), Some(ty)) = (
            extract_pat_ident(&pt.pat),
            extract_base_type_name(&pt.ty),
        ) {
            return Some((ident, ty));
        }
    }
    None
}

fn flatten_use_tree(prefix: Vec<String>, tree: &UseTree, out: &mut Vec<ImportEntry>) {
    match tree {
        UseTree::Path(up) => {
            let mut next = prefix;
            next.push(up.ident.to_string());
            flatten_use_tree(next, &up.tree, out);
        }
        UseTree::Name(un) => {
            let name = un.ident.to_string();
            let mut full = prefix;
            if name != "self" {
                full.push(name.clone());
            }
            if let Some(local) = full.last().cloned() {
                out.push(ImportEntry {
                    local_name: local,
                    path: full,
                });
            }
        }
        UseTree::Rename(ur) => {
            let mut full = prefix;
            let ident = ur.ident.to_string();
            if ident != "self" {
                full.push(ident);
            }
            out.push(ImportEntry {
                local_name: ur.rename.to_string(),
                path: full,
            });
        }
        UseTree::Group(ug) => {
            for item in &ug.items {
                flatten_use_tree(prefix.clone(), item, out);
            }
        }
        UseTree::Glob(_) => {}
    }
}

fn path_segments(path: &syn::Path) -> Vec<String> {
    path.segments.iter().map(|s| s.ident.to_string()).collect()
}

fn infer_expr_type(
    expr: &Expr,
    local_types: &HashMap<String, String>,
    fn_return_types: &HashMap<String, String>,
) -> Option<String> {
    match expr {
        Expr::Path(ep) => {
            let segs = path_segments(&ep.path);
            if segs.len() == 1 {
                local_types.get(&segs[0]).cloned()
            } else {
                None
            }
        }
        Expr::Struct(es) => es.path.segments.last().map(|s| s.ident.to_string()),
        Expr::Call(ec) => {
            if let Expr::Path(ep) = &*ec.func {
                let segs = path_segments(&ep.path);
                if segs.last().map(|s| s == "black_box").unwrap_or(false) && ec.args.len() == 1 {
                    return infer_expr_type(&ec.args[0], local_types, fn_return_types);
                }
                if segs.len() >= 2 {
                    // e.g., `OrderBook::new(...)` -> `OrderBook`, or `itch::ItchFeedHandler::new(...)` -> `ItchFeedHandler`
                    let type_cand = &segs[segs.len() - 2];
                    if type_cand
                        .chars()
                        .next()
                        .map(|c| c.is_uppercase())
                        .unwrap_or(false)
                    {
                        return Some(type_cand.clone());
                    }
                } else if segs.len() == 1 {
                    if let Some(ret) = fn_return_types.get(&segs[0]) {
                        return Some(ret.clone());
                    }
                }
            }
            None
        }
        Expr::Closure(ec) => {
            // Look at closure body or tail return expression (e.g. `|| { let mut t = SequenceTracker::new(...); t }`)
            infer_expr_type(&ec.body, local_types, fn_return_types)
        }
        Expr::Block(eb) => {
            let mut block_locals = local_types.clone();
            for stmt in &eb.block.stmts {
                if let syn::Stmt::Local(loc) = stmt {
                    if let Some(ident) = extract_pat_ident(&loc.pat) {
                        if let Some((pat_id, pat_ty)) = extract_pat_type_and_ident(&loc.pat) {
                            block_locals.insert(pat_id, pat_ty);
                        } else if let Some(init) = &loc.init {
                            if let Some(ty) = infer_expr_type(&init.expr, &block_locals, fn_return_types) {
                                block_locals.insert(ident, ty);
                            }
                        }
                    }
                }
            }
            if let Some(syn::Stmt::Expr(tail, None)) = eb.block.stmts.last() {
                infer_expr_type(tail, &block_locals, fn_return_types)
            } else {
                None
            }
        }
        Expr::Reference(er) => infer_expr_type(&er.expr, local_types, fn_return_types),
        Expr::Paren(ep) => infer_expr_type(&ep.expr, local_types, fn_return_types),
        Expr::Group(eg) => infer_expr_type(&eg.expr, local_types, fn_return_types),
        _ => None,
    }
}

fn line_snippet(raw_lines: &[&str], line: usize) -> String {
    raw_lines
        .get(line.saturating_sub(1))
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

struct FnBodyVisitor<'a> {
    raw_lines: &'a [&'a str],
    fn_return_types: &'a HashMap<String, String>,
    local_types: HashMap<String, String>,
    calls: Vec<CallSiteAst>,
    in_call_func: bool,
}

impl<'a> FnBodyVisitor<'a> {
    fn record(&mut self, line: usize, kind: &'static str, callee: String, receiver_type: Option<String>, method_name: Option<String>, path: Vec<String>) {
        self.calls.push(CallSiteAst {
            line,
            kind,
            callee,
            receiver_type,
            method_name,
            path,
            code: line_snippet(self.raw_lines, line),
        });
    }
}

impl<'ast, 'a> Visit<'ast> for FnBodyVisitor<'a> {
    fn visit_local(&mut self, node: &'ast Local) {
        if let Some((ident, ty)) = extract_pat_type_and_ident(&node.pat) {
            self.local_types.insert(ident, ty);
        } else if let (Some(ident), Some(init)) = (extract_pat_ident(&node.pat), &node.init) {
            if let Some(ty) = infer_expr_type(&init.expr, &self.local_types, self.fn_return_types) {
                self.local_types.insert(ident, ty);
            }
        }
        visit::visit_local(self, node);
    }

    fn visit_expr_call(&mut self, node: &'ast syn::ExprCall) {
        let line = node.span().start().line;
        if let Expr::Path(ep) = &*node.func {
            let segs = path_segments(&ep.path);
            if !segs.is_empty() {
                self.record(line, "call", segs.join("::"), None, None, segs);
            }
        }
        let prev = self.in_call_func;
        self.in_call_func = true;
        visit::visit_expr(self, &node.func);
        self.in_call_func = prev;
        for arg in &node.args {
            visit::visit_expr(self, arg);
        }
    }

    fn visit_expr_method_call(&mut self, node: &'ast syn::ExprMethodCall) {
        let line = node.method.span().start().line;
        let method_name = node.method.to_string();
        let recv_type = infer_expr_type(&node.receiver, &self.local_types, self.fn_return_types);

        if let Some(ref rty) = recv_type {
            self.record(
                line,
                "method",
                format!("{rty}::{method_name}"),
                Some(rty.clone()),
                Some(method_name.clone()),
                vec![rty.clone(), method_name.clone()],
            );
        } else if let Expr::Path(ep) = &*node.receiver {
            let segs = path_segments(&ep.path);
            if segs.len() == 1 && segs[0] == "self" {
                if let Some(self_ty) = self.local_types.get("self").cloned() {
                    self.record(
                        line,
                        "method",
                        format!("{self_ty}::{method_name}"),
                        Some(self_ty.clone()),
                        Some(method_name.clone()),
                        vec![self_ty, method_name.clone()],
                    );
                }
            }
        }

        // Handle Criterion `iter_batched(setup, |mut arg| ...)` / `iter_batched_ref(setup, |arg| ...)`
        let mut closure_override: Option<(String, String)> = None;
        if (method_name == "iter_batched" || method_name == "iter_batched_ref") && node.args.len() >= 2 {
            let setup_ty = match &node.args[0] {
                Expr::Path(ep) => {
                    let segs = path_segments(&ep.path);
                    if segs.len() >= 2 {
                        let cand = &segs[segs.len() - 2];
                        if cand.chars().next().map(|c| c.is_uppercase()).unwrap_or(false) {
                            Some(cand.clone())
                        } else {
                            None
                        }
                    } else if segs.len() == 1 {
                        self.local_types
                            .get(&segs[0])
                            .or_else(|| self.fn_return_types.get(&segs[0]))
                            .cloned()
                    } else {
                        None
                    }
                }
                other => infer_expr_type(other, &self.local_types, self.fn_return_types),
            };
            if let Some(ty) = setup_ty {
                if let Expr::Closure(ec) = &node.args[1] {
                    if let Some(first_param) = ec.inputs.first() {
                        if let Some(param_name) = extract_pat_ident(first_param) {
                            closure_override = Some((param_name, ty));
                        }
                    }
                }
            }
        }

        visit::visit_expr(self, &node.receiver);
        for (idx, arg) in node.args.iter().enumerate() {
            if idx == 1 {
                if let Some((ref pname, ref pty)) = closure_override {
                    let old = self.local_types.insert(pname.clone(), pty.clone());
                    visit::visit_expr(self, arg);
                    if let Some(prev) = old {
                        self.local_types.insert(pname.clone(), prev);
                    } else {
                        self.local_types.remove(pname);
                    }
                    continue;
                }
            }
            visit::visit_expr(self, arg);
        }
    }

    fn visit_expr_struct(&mut self, node: &'ast syn::ExprStruct) {
        let line = node.path.span().start().line;
        let segs = path_segments(&node.path);
        if !segs.is_empty() {
            self.record(line, "type_ref", segs.join("::"), None, None, segs);
        }
        visit::visit_expr_struct(self, node);
    }

    fn visit_expr_path(&mut self, node: &'ast syn::ExprPath) {
        if !self.in_call_func {
            let segs = path_segments(&node.path);
            if segs.len() >= 2 {
                let line = node.path.span().start().line;
                self.record(line, "type_ref", segs.join("::"), None, None, segs);
            }
        }
        visit::visit_expr_path(self, node);
    }
}

fn format_fn_sig(inputs: &syn::punctuated::Punctuated<FnArg, syn::token::Comma>, output: &ReturnType) -> (String, String) {
    let params: Vec<String> = inputs.iter().map(tokens_to_compact_string).collect();
    let in_type = format!("({})", params.join(", "));
    let out_type = match output {
        ReturnType::Default => "()".to_string(),
        ReturnType::Type(_, ty) => tokens_to_compact_string(ty),
    };
    (in_type, out_type)
}

fn seed_param_types(
    inputs: &syn::punctuated::Punctuated<FnArg, syn::token::Comma>,
    owner_type: Option<&str>,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(owner) = owner_type {
        map.insert("self".to_string(), owner.to_string());
    }
    for arg in inputs {
        if let FnArg::Typed(pt) = arg {
            if let (Some(ident), Some(ty)) = (
                extract_pat_ident(&pt.pat),
                extract_base_type_name(&pt.ty),
            ) {
                map.insert(ident, ty);
            }
        }
    }
    map
}

fn parse_criterion_group(tokens: &TokenStream, known_fns: &HashSet<String>) -> Vec<String> {
    let text = tokens.to_string();
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (idx, part) in text.split(',').enumerate() {
        if idx == 0 {
            continue;
        }
        let candidate = part
            .trim()
            .rsplit("::")
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if known_fns.contains(&candidate) && seen.insert(candidate.clone()) {
            out.push(candidate);
        }
    }
    out
}

fn analyze_file(input: FileInput) -> FileAstReport {
    let src = fs::read_to_string(&input.path).unwrap_or_default();
    let raw_lines: Vec<&str> = src.lines().collect();

    let parsed: File = match syn::parse_file(&src) {
        Ok(f) => f,
        Err(_) => {
            return FileAstReport {
                node_id: input.node_id,
                crate_ident: input.crate_ident,
                path: input.path,
                submodules: Vec::new(),
                imports: Vec::new(),
                execution_order: Vec::new(),
                functions: Vec::new(),
            };
        }
    };

    let mut submodules = Vec::new();
    let mut imports = Vec::new();
    let mut fn_return_types = HashMap::new();
    let mut top_fn_names = HashSet::new();
    let mut raw_items_fn: Vec<(&ItemFn, Option<String>)> = Vec::new();
    let mut raw_impl_fns: Vec<(&ImplItemFn, String)> = Vec::new();
    let mut macro_groups: Vec<TokenStream> = Vec::new();

    for item in &parsed.items {
        match item {
            Item::Mod(ItemMod { ident, content: None, .. }) => {
                submodules.push(ident.to_string());
            }
            Item::Use(ItemUse { tree, .. }) => {
                flatten_use_tree(Vec::new(), tree, &mut imports);
            }
            Item::Fn(f) => {
                let name = f.sig.ident.to_string();
                top_fn_names.insert(name.clone());
                if let ReturnType::Type(_, ty) = &f.sig.output {
                    if let Some(ret) = extract_base_type_name(ty) {
                        fn_return_types.insert(name, ret);
                    }
                }
                raw_items_fn.push((f, None));
            }
            Item::Impl(ItemImpl { self_ty, items, .. }) => {
                if let Some(owner) = extract_base_type_name(self_ty) {
                    for impl_item in items {
                        if let ImplItem::Fn(mf) = impl_item {
                            raw_impl_fns.push((mf, owner.clone()));
                        }
                    }
                }
            }
            Item::Macro(im) => {
                if im.mac.path.segments.last().map(|s| s.ident == "criterion_group").unwrap_or(false) {
                    macro_groups.push(im.mac.tokens.clone());
                }
            }
            _ => {}
        }
    }

    let mut execution_order = Vec::new();
    for tokens in macro_groups {
        execution_order.extend(parse_criterion_group(&tokens, &top_fn_names));
    }

    let mut functions = Vec::new();

    for (f, owner) in raw_items_fn {
        let name = f.sig.ident.to_string();
        let (in_type, out_type) = format_fn_sig(&f.sig.inputs, &f.sig.output);
        let span = f.span();
        let mut visitor = FnBodyVisitor {
            raw_lines: &raw_lines,
            fn_return_types: &fn_return_types,
            local_types: seed_param_types(&f.sig.inputs, owner.as_deref()),
            calls: Vec::new(),
            in_call_func: false,
        };
        visitor.visit_block(&f.block);
        functions.push(FunctionAst {
            qual_name: name.clone(),
            name,
            owner_type: owner,
            in_type,
            out_type,
            start_line: span.start().line,
            end_line: span.end().line,
            calls: visitor.calls,
        });
    }

    for (mf, owner) in raw_impl_fns {
        let name = mf.sig.ident.to_string();
        let (in_type, out_type) = format_fn_sig(&mf.sig.inputs, &mf.sig.output);
        let span = mf.span();
        let mut visitor = FnBodyVisitor {
            raw_lines: &raw_lines,
            fn_return_types: &fn_return_types,
            local_types: seed_param_types(&mf.sig.inputs, Some(&owner)),
            calls: Vec::new(),
            in_call_func: false,
        };
        visitor.visit_block(&mf.block);
        functions.push(FunctionAst {
            qual_name: format!("{owner}::{name}"),
            name,
            owner_type: Some(owner),
            in_type,
            out_type,
            start_line: span.start().line,
            end_line: span.end().line,
            calls: visitor.calls,
        });
    }

    FileAstReport {
        node_id: input.node_id,
        crate_ident: input.crate_ident,
        path: input.path,
        submodules,
        imports,
        execution_order,
        functions,
    }
}

fn main() {
    let mut buf = String::new();
    io::stdin().read_to_string(&mut buf).expect("failed to read stdin JSON");
    let batch: BatchInput = serde_json::from_str(&buf).expect("invalid BatchInput JSON");

    let reports: Vec<FileAstReport> = batch.files.into_iter().map(analyze_file).collect();
    let out = BatchOutput { files: reports };
    println!("{}", serde_json::to_string(&out).expect("serialize failed"));
}
