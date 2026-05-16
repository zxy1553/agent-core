;; TypeScript tree-sitter query patterns for tag extraction
;; Extracts definitions (@definition.*) and references (@reference)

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
  name: (type_identifier) @name) @definition.class

;; Exported class declarations
(export_statement
  declaration: (class_declaration
    name: (type_identifier) @name)) @definition.class

;; ============================================================================
;; Interface declarations
;; ============================================================================

(interface_declaration
  name: (type_identifier) @name) @definition.interface

;; Exported interface declarations
(export_statement
  declaration: (interface_declaration
    name: (type_identifier) @name)) @definition.interface

;; ============================================================================
;; Type alias declarations
;; ============================================================================

(type_alias_declaration
  name: (type_identifier) @name) @definition.type

;; Exported type alias declarations
(export_statement
  declaration: (type_alias_declaration
    name: (type_identifier) @name)) @definition.type

;; ============================================================================
;; Enum declarations
;; ============================================================================

(enum_declaration
  name: (identifier) @name) @definition.enum

;; Exported enum declarations
(export_statement
  declaration: (enum_declaration
    name: (identifier) @name)) @definition.enum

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
(type_identifier) @reference
