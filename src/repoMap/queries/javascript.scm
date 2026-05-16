;; JavaScript tree-sitter query patterns for tag extraction
;; Adapted from TypeScript patterns: no type_identifier, interface, type alias, or enum

;; ============================================================================
;; Function declarations
;; ============================================================================

(function_declaration
  name: (identifier) @name) @definition.function

;; Exported function declarations
(export_statement
  declaration: (function_declaration
    name: (identifier) @name)) @definition.function

;; ============================================================================
;; Class declarations
;; ============================================================================

(class_declaration
  name: (identifier) @name) @definition.class

;; Exported class declarations
(export_statement
  declaration: (class_declaration
    name: (identifier) @name)) @definition.class

;; ============================================================================
;; Method definitions (inside class body)
;; ============================================================================

(method_definition
  name: (property_identifier) @name) @definition.method

;; ============================================================================
;; Arrow function exports (const X = () => ...)
;; ============================================================================

(export_statement
  declaration: (lexical_declaration
    (variable_declarator
      name: (identifier) @name
      value: (arrow_function)))) @definition.function

;; ============================================================================
;; Exported const/let (non-arrow)
;; ============================================================================

(export_statement
  declaration: (lexical_declaration
    (variable_declarator
      name: (identifier) @name))) @definition.variable

;; ============================================================================
;; References: all identifiers (filtered to cross-file by graph module)
;; ============================================================================

(identifier) @reference
