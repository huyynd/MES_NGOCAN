--
-- PostgreSQL database dump
--


-- Dumped from database version 17.10
-- Dumped by pg_dump version 17.10

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', 'public', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: gen_code_trg(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.gen_code_trg() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  prefix  text := TG_ARGV[0];
  width   int  := TG_ARGV[1]::int;
  colname text := TG_ARGV[2];
  cur     text;
  nextn   int;
  rec     jsonb;
BEGIN
  rec := to_jsonb(NEW);
  cur := rec->>colname;
  IF cur IS NULL OR cur = '' THEN
    EXECUTE format(
      'SELECT COALESCE(MAX(NULLIF(regexp_replace(%I, ''[^0-9]'', '''', ''g''), '''')::int), 0) + 1 FROM %I',
      colname, TG_TABLE_NAME
    ) INTO nextn;
    rec := jsonb_set(rec, ARRAY[colname], to_jsonb(prefix || lpad(nextn::text, width, '0')));
    NEW := jsonb_populate_record(NEW, rec);
  END IF;
  RETURN NEW;
END
$$;


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;


--
-- Name: bom_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bom_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: bom_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bom_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bom_id uuid NOT NULL,
    material_id uuid NOT NULL,
    quantity numeric(14,4) DEFAULT 0 NOT NULL,
    unit character varying(30),
    ratio_percent numeric(7,3),
    line_no integer DEFAULT 1 NOT NULL,
    note text
);


--
-- Name: boms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.boms (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bom_code character varying(30) NOT NULL,
    product_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    bom_type character varying(30) DEFAULT 'Định mức NVL'::character varying NOT NULL,
    output_quantity numeric(14,3) DEFAULT 1 NOT NULL,
    output_unit character varying(30),
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    note text,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    process_id uuid,
    CONSTRAINT boms_bom_type_check CHECK (((bom_type)::text = ANY ((ARRAY['Định mức NVL'::character varying, 'Công thức pha màu'::character varying])::text[]))),
    CONSTRAINT boms_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: customer_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.customer_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_code character varying(30) NOT NULL,
    name character varying(255) NOT NULL,
    customer_type character varying(20) DEFAULT 'Khách sỉ'::character varying NOT NULL,
    phone character varying(30),
    email character varying(150),
    address text,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT customers_customer_type_check CHECK (((customer_type)::text = ANY ((ARRAY['Khách sỉ'::character varying, 'Khách lẻ'::character varying])::text[]))),
    CONSTRAINT customers_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: delivery_note_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_note_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    delivery_note_id uuid NOT NULL,
    product_id uuid,
    product_name character varying(255),
    specs jsonb DEFAULT '{}'::jsonb NOT NULL,
    quantity numeric(14,2) DEFAULT 0 NOT NULL,
    unit character varying(30),
    unit_price numeric(16,2) DEFAULT 0 NOT NULL,
    amount numeric(16,2) DEFAULT 0 NOT NULL,
    line_no integer
);


--
-- Name: delivery_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    note_code character varying(30),
    sales_order_id uuid,
    customer_id uuid,
    delivery_date date,
    status character varying(40) DEFAULT 'Đã xuất hóa đơn'::character varying NOT NULL,
    note text,
    total_amount numeric(16,2) DEFAULT 0 NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    paid_amount numeric(16,2) DEFAULT 0 NOT NULL,
    CONSTRAINT delivery_notes_status_check CHECK (((status)::text = ANY ((ARRAY['Bản nháp'::character varying, 'Giao hàng'::character varying, 'Đã xuất hóa đơn'::character varying, 'Chờ thanh toán'::character varying, 'Đã thanh toán 1 phần'::character varying, 'Đã thanh toán'::character varying, 'Đã hủy'::character varying])::text[])))
);


--
-- Name: employee_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.employee_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: employees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.employees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    employee_code character varying(20) NOT NULL,
    name character varying(150) NOT NULL,
    factory character varying(50),
    "position" character varying(100),
    skill_level character varying(30),
    phone character varying(30),
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT employees_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: inventory_stock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_stock (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    location_id uuid,
    attr_size character varying(100) DEFAULT ''::character varying NOT NULL,
    attr_thickness character varying(100) DEFAULT ''::character varying NOT NULL,
    attr_color character varying(100) DEFAULT ''::character varying NOT NULL,
    quantity numeric(14,2) DEFAULT 0 NOT NULL,
    unit character varying(30),
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    expiry_date date,
    counted_qty numeric(14,2),
    counted_date date,
    specs jsonb DEFAULT '{}'::jsonb NOT NULL,
    spec_key text DEFAULT ''::text NOT NULL,
    lot_code character varying(40) DEFAULT ''::character varying NOT NULL,
    prod_order_id uuid
);


--
-- Name: inventory_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    location_id uuid,
    trx_type character varying(20) NOT NULL,
    quantity numeric(14,2) NOT NULL,
    attr_size character varying(100) DEFAULT ''::character varying,
    attr_thickness character varying(100) DEFAULT ''::character varying,
    attr_color character varying(100) DEFAULT ''::character varying,
    ref_code character varying(50),
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    specs jsonb DEFAULT '{}'::jsonb NOT NULL,
    spec_key text DEFAULT ''::text NOT NULL,
    lot_code character varying(40) DEFAULT ''::character varying NOT NULL,
    CONSTRAINT inventory_transactions_trx_type_check CHECK (((trx_type)::text = ANY ((ARRAY['Nhập'::character varying, 'Xuất'::character varying, 'Điều chỉnh'::character varying])::text[])))
);


--
-- Name: location_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.location_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    warehouse_id uuid NOT NULL,
    location_code character varying(30) NOT NULL,
    name character varying(150) NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    zone_id uuid
);


--
-- Name: machine_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    machine_code character varying(30) NOT NULL,
    name character varying(150) NOT NULL,
    factory character varying(50) NOT NULL,
    machine_type character varying(50),
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    capacity_per_hour numeric(10,2) DEFAULT 0,
    expected_lifespan_hours numeric(14,2) DEFAULT 0,
    installation_date date DEFAULT CURRENT_DATE,
    CONSTRAINT machines_factory_check CHECK (((factory)::text = ANY ((ARRAY['Nhà máy thổi'::character varying, 'Nhà máy cắt'::character varying])::text[]))),
    CONSTRAINT machines_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Bảo trì'::character varying, 'Ngừng'::character varying])::text[])))
);


--
-- Name: outbound_slip_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outbound_slip_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slip_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity numeric DEFAULT 0 NOT NULL,
    unit character varying,
    lot_code character varying DEFAULT ''::character varying,
    note text
);


--
-- Name: outbound_slips; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outbound_slips (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slip_code character varying,
    slip_date date DEFAULT CURRENT_DATE,
    purpose character varying,
    location_id uuid,
    prod_order_id uuid,
    status character varying DEFAULT 'Chờ xuất'::character varying,
    note text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    confirmed_at timestamp with time zone
);


--
-- Name: process_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.process_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: process_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.process_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    process_id uuid NOT NULL,
    seq integer DEFAULT 1 NOT NULL,
    name character varying(100) NOT NULL,
    machine_type character varying(80),
    input_product_id uuid,
    output_product_id uuid,
    yield_percent numeric(7,3),
    scrap_percent numeric(7,3),
    note text,
    workshop character varying(100),
    machine_id uuid,
    input_product_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    duration_minutes numeric(12,2),
    inputs jsonb DEFAULT '[]'::jsonb NOT NULL,
    output_quantity numeric(14,2),
    output_unit character varying(30),
    machine_ids jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: prod_order_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.prod_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: product_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    name character varying(255),
    content_type character varying(120),
    is_image boolean DEFAULT false NOT NULL,
    data text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: product_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.product_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: production_material_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.production_material_usage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    production_order_id uuid NOT NULL,
    material_id uuid NOT NULL,
    qty numeric(14,2) DEFAULT 0 NOT NULL,
    unit character varying(30),
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: production_order_materials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.production_order_materials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    production_order_id uuid NOT NULL,
    material_id uuid NOT NULL,
    qty numeric DEFAULT 0 NOT NULL,
    unit character varying,
    note text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: production_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.production_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_code character varying(30) NOT NULL,
    sales_order_id uuid,
    customer_id uuid,
    product_id uuid NOT NULL,
    quantity numeric(14,2) NOT NULL,
    unit character varying(30),
    attr_size character varying(100),
    attr_thickness character varying(100),
    attr_color character varying(100),
    finishing jsonb DEFAULT '[]'::jsonb NOT NULL,
    machine_id uuid,
    planned_date date,
    shift character varying(20),
    assigned_team character varying(100),
    group_key character varying(200),
    due_date date,
    status character varying(20) DEFAULT 'Chờ duyệt'::character varying NOT NULL,
    note text,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sales_order_item_id uuid,
    inventory_posted boolean DEFAULT false NOT NULL,
    assigned_worker character varying(100),
    specs jsonb DEFAULT '{}'::jsonb NOT NULL,
    spec_key text DEFAULT ''::text NOT NULL,
    posted_qty numeric(14,2) DEFAULT 0 NOT NULL,
    priority character varying(30) DEFAULT 'Trung bình'::character varying NOT NULL,
    material_type character varying(30),
    mix_ratio jsonb DEFAULT '[]'::jsonb NOT NULL,
    materials_issued boolean DEFAULT false,
    materials_issued_at timestamp with time zone,
    CONSTRAINT production_orders_quantity_check CHECK ((quantity > (0)::numeric)),
    CONSTRAINT production_orders_shift_check CHECK ((((shift)::text = ANY ((ARRAY['Ca 1'::character varying, 'Ca 2'::character varying, 'Ca 3'::character varying])::text[])) OR (shift IS NULL))),
    CONSTRAINT production_orders_status_check CHECK (((status)::text = ANY (ARRAY['Chờ duyệt'::text, 'Đã lên kế hoạch'::text, 'Chờ nguyên vật liệu'::text, 'Đang sản xuất'::text, 'Hoàn thành'::text, 'Đã hủy'::text])))
);


--
-- Name: production_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.production_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    production_order_id uuid NOT NULL,
    task_code character varying(40) NOT NULL,
    stage character varying(20) NOT NULL,
    quantity numeric(14,2) DEFAULT 0 NOT NULL,
    machine_id uuid,
    shift character varying(20),
    planned_date date,
    assigned_team character varying(100),
    assigned_worker character varying(100),
    status character varying(20) DEFAULT 'Chờ'::character varying NOT NULL,
    seq integer DEFAULT 1 NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    planned_end_date date,
    actual_qty numeric(14,2),
    scrap_qty numeric(14,2) DEFAULT 0 NOT NULL,
    posted_qty numeric(14,2) DEFAULT 0 NOT NULL,
    CONSTRAINT production_tasks_stage_check CHECK (((stage)::text = ANY ((ARRAY['Thổi'::character varying, 'Cắt'::character varying])::text[]))),
    CONSTRAINT production_tasks_status_check CHECK (((status)::text = ANY ((ARRAY['Chờ'::character varying, 'Đang sản xuất'::character varying, 'Dừng sản xuất'::character varying, 'Hoàn thành'::character varying, 'Đã hủy'::character varying])::text[])))
);


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_code character varying(30) NOT NULL,
    product_name character varying(255) NOT NULL,
    production_area character varying(100),
    category character varying(100),
    product_type character varying(30) NOT NULL,
    product_group character varying(100),
    unit character varying(30),
    barcode_type character varying(30),
    tracking_type character varying(20),
    is_pqc_required boolean DEFAULT false NOT NULL,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    description text,
    attributes jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    product_types jsonb DEFAULT '[]'::jsonb NOT NULL,
    min_quantity numeric,
    warehouse_limits jsonb DEFAULT '[]'::jsonb,
    CONSTRAINT products_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[]))),
    CONSTRAINT products_tracking_type_check CHECK (((tracking_type)::text = ANY ((ARRAY['Theo lô'::character varying, 'Theo serial'::character varying])::text[])))
);


--
-- Name: role_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.role_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_code character varying(20) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    permissions jsonb DEFAULT '{}'::jsonb NOT NULL,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_admin boolean DEFAULT false NOT NULL,
    parent_id uuid,
    CONSTRAINT roles_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: sales_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sales_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sales_order_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity numeric(14,2) NOT NULL,
    unit character varying(30),
    attr_size character varying(100),
    attr_thickness character varying(100),
    attr_color character varying(100),
    note text,
    is_planned boolean DEFAULT false NOT NULL,
    planned_qty numeric(14,2) DEFAULT 0 NOT NULL,
    specs jsonb DEFAULT '{}'::jsonb NOT NULL,
    spec_key text DEFAULT ''::text NOT NULL,
    core_weight numeric(14,2),
    total_weight numeric(14,2),
    planned_start_date date,
    planned_end_date date,
    actual_start_date timestamp with time zone,
    actual_end_date timestamp with time zone,
    mix_ratio jsonb DEFAULT '[]'::jsonb NOT NULL,
    material_type character varying(30),
    unit_price numeric DEFAULT 0,
    CONSTRAINT sales_order_items_quantity_check CHECK ((quantity > (0)::numeric))
);


--
-- Name: sales_order_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sales_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sales_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sales_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_code character varying(30) NOT NULL,
    customer_id uuid NOT NULL,
    order_date date DEFAULT CURRENT_DATE NOT NULL,
    due_date date,
    status character varying(50) DEFAULT 'Mới'::character varying NOT NULL,
    note text,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    priority character varying(30) DEFAULT 'Trung bình'::character varying NOT NULL,
    material_type character varying(30),
    mix_ratio jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT sales_orders_status_check CHECK (((status)::text = ANY ((ARRAY['Mới'::character varying, 'Đang sản xuất'::character varying, 'Hoàn thành sản xuất'::character varying, 'Chuyển hàng 1 phần'::character varying, 'Đang vận chuyển'::character varying, 'Đã vận chuyển, chưa thanh toán'::character varying, 'Đã thanh toán'::character varying, 'Hoàn thành'::character varying, 'Đã hủy'::character varying])::text[])))
);


--
-- Name: shift_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.shift_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: shifts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shifts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shift_code character varying(20) NOT NULL,
    name character varying(50) NOT NULL,
    start_time time without time zone,
    end_time time without time zone,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shifts_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: tech_processes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_processes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    process_code character varying(20) NOT NULL,
    name character varying(200) NOT NULL,
    product_id uuid,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    note text,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tech_processes_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username character varying(50) NOT NULL,
    password_hash character varying(255) NOT NULL,
    full_name character varying(150),
    role_id uuid,
    status character varying(20) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    team character varying(100),
    permissions jsonb DEFAULT '{}'::jsonb NOT NULL,
    linked_worker character varying(100),
    CONSTRAINT users_status_check CHECK (((status)::text = ANY ((ARRAY['Hoạt động'::character varying, 'Không hoạt động'::character varying])::text[])))
);


--
-- Name: warehouse_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.warehouse_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: warehouses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.warehouses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    warehouse_code character varying(30) NOT NULL,
    name character varying(150) NOT NULL,
    warehouse_type character varying(20) DEFAULT 'NVL'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status character varying(30) DEFAULT 'Hoạt động'::character varying NOT NULL,
    purpose character varying(150),
    factory character varying(100),
    workshop character varying(100),
    address character varying(255),
    manager character varying(100),
    department character varying(100),
    phone character varying(50),
    description text,
    allow_inbound boolean DEFAULT true,
    allow_outbound boolean DEFAULT true,
    allow_transfer boolean DEFAULT true,
    allow_manufacturing boolean DEFAULT true,
    require_qc boolean DEFAULT false,
    require_approval boolean DEFAULT false,
    outbound_method character varying(50) DEFAULT 'FIFO'::character varying,
    capacity_unit character varying(20),
    max_capacity numeric,
    capacity_warning numeric,
    CONSTRAINT warehouses_warehouse_type_check CHECK (((warehouse_type)::text = ANY ((ARRAY['NVL'::character varying, 'BTP'::character varying, 'TP'::character varying])::text[])))
);


--
-- Name: work_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_schedules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    employee_id uuid NOT NULL,
    work_date date NOT NULL,
    shift_id uuid,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    check_in_at timestamp with time zone,
    check_out_at timestamp with time zone
);


--
-- Name: zone_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.zone_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: zones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.zones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    warehouse_id uuid,
    zone_code character varying(30) DEFAULT ('KV'::text || lpad((nextval('public.zone_code_seq'::regclass))::text, 3, '0'::text)) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    status character varying(30) DEFAULT 'Hoạt động'::character varying NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: bom_lines bom_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bom_lines
    ADD CONSTRAINT bom_lines_pkey PRIMARY KEY (id);


--
-- Name: boms boms_bom_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.boms
    ADD CONSTRAINT boms_bom_code_key UNIQUE (bom_code);


--
-- Name: boms boms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.boms
    ADD CONSTRAINT boms_pkey PRIMARY KEY (id);


--
-- Name: customers customers_customer_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_customer_code_key UNIQUE (customer_code);


--
-- Name: customers customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);


--
-- Name: delivery_note_items delivery_note_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_note_items
    ADD CONSTRAINT delivery_note_items_pkey PRIMARY KEY (id);


--
-- Name: delivery_notes delivery_notes_note_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_note_code_key UNIQUE (note_code);


--
-- Name: delivery_notes delivery_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_pkey PRIMARY KEY (id);


--
-- Name: employees employees_employee_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_employee_code_key UNIQUE (employee_code);


--
-- Name: employees employees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);


--
-- Name: inventory_stock inventory_stock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_stock
    ADD CONSTRAINT inventory_stock_pkey PRIMARY KEY (id);


--
-- Name: inventory_transactions inventory_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_pkey PRIMARY KEY (id);


--
-- Name: locations locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);


--
-- Name: locations locations_warehouse_id_location_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_warehouse_id_location_code_key UNIQUE (warehouse_id, location_code);


--
-- Name: machines machines_machine_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_machine_code_key UNIQUE (machine_code);


--
-- Name: machines machines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_pkey PRIMARY KEY (id);


--
-- Name: outbound_slip_lines outbound_slip_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slip_lines
    ADD CONSTRAINT outbound_slip_lines_pkey PRIMARY KEY (id);


--
-- Name: outbound_slips outbound_slips_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slips
    ADD CONSTRAINT outbound_slips_pkey PRIMARY KEY (id);


--
-- Name: outbound_slips outbound_slips_slip_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slips
    ADD CONSTRAINT outbound_slips_slip_code_key UNIQUE (slip_code);


--
-- Name: process_steps process_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_steps
    ADD CONSTRAINT process_steps_pkey PRIMARY KEY (id);


--
-- Name: product_attachments product_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attachments
    ADD CONSTRAINT product_attachments_pkey PRIMARY KEY (id);


--
-- Name: production_material_usage production_material_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_material_usage
    ADD CONSTRAINT production_material_usage_pkey PRIMARY KEY (id);


--
-- Name: production_material_usage production_material_usage_production_order_id_material_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_material_usage
    ADD CONSTRAINT production_material_usage_production_order_id_material_id_key UNIQUE (production_order_id, material_id);


--
-- Name: production_order_materials production_order_materials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_order_materials
    ADD CONSTRAINT production_order_materials_pkey PRIMARY KEY (id);


--
-- Name: production_orders production_orders_order_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_order_code_key UNIQUE (order_code);


--
-- Name: production_orders production_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_pkey PRIMARY KEY (id);


--
-- Name: production_tasks production_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_tasks
    ADD CONSTRAINT production_tasks_pkey PRIMARY KEY (id);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: products products_product_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_product_code_key UNIQUE (product_code);


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);


--
-- Name: roles roles_role_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_role_code_key UNIQUE (role_code);


--
-- Name: sales_order_items sales_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_order_items
    ADD CONSTRAINT sales_order_items_pkey PRIMARY KEY (id);


--
-- Name: sales_orders sales_orders_order_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_orders
    ADD CONSTRAINT sales_orders_order_code_key UNIQUE (order_code);


--
-- Name: sales_orders sales_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_orders
    ADD CONSTRAINT sales_orders_pkey PRIMARY KEY (id);


--
-- Name: shifts shifts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shifts
    ADD CONSTRAINT shifts_pkey PRIMARY KEY (id);


--
-- Name: shifts shifts_shift_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shifts
    ADD CONSTRAINT shifts_shift_code_key UNIQUE (shift_code);


--
-- Name: tech_processes tech_processes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_processes
    ADD CONSTRAINT tech_processes_pkey PRIMARY KEY (id);


--
-- Name: tech_processes tech_processes_process_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_processes
    ADD CONSTRAINT tech_processes_process_code_key UNIQUE (process_code);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- Name: warehouses warehouses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.warehouses
    ADD CONSTRAINT warehouses_pkey PRIMARY KEY (id);


--
-- Name: warehouses warehouses_warehouse_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.warehouses
    ADD CONSTRAINT warehouses_warehouse_code_key UNIQUE (warehouse_code);


--
-- Name: work_schedules work_schedules_employee_id_work_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_schedules
    ADD CONSTRAINT work_schedules_employee_id_work_date_key UNIQUE (employee_id, work_date);


--
-- Name: work_schedules work_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_schedules
    ADD CONSTRAINT work_schedules_pkey PRIMARY KEY (id);


--
-- Name: zones zones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zones
    ADD CONSTRAINT zones_pkey PRIMARY KEY (id);


--
-- Name: zones zones_zone_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zones
    ADD CONSTRAINT zones_zone_code_key UNIQUE (zone_code);


--
-- Name: idx_bl_bom; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bl_bom ON public.bom_lines USING btree (bom_id);


--
-- Name: idx_bl_mat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bl_mat ON public.bom_lines USING btree (material_id);


--
-- Name: idx_bomlines_bom; Type: INDEX; Schema: public; Owner: -
--

-- (idx_bomlines_bom: bỏ 2026-12-08 — trùng idx_bl_bom, xem mục 47)


--
-- Name: idx_boms_process; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_boms_process ON public.boms USING btree (process_id);


--
-- Name: idx_boms_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_boms_product ON public.boms USING btree (product_id);


--
-- Name: idx_dn_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dn_customer ON public.delivery_notes USING btree (customer_id);


--
-- Name: idx_dn_so; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dn_so ON public.delivery_notes USING btree (sales_order_id);


--
-- Name: idx_dni_dn; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dni_dn ON public.delivery_note_items USING btree (delivery_note_id);


--
-- Name: idx_dni_note; Type: INDEX; Schema: public; Owner: -
--

-- (idx_dni_note: bỏ 2026-12-08 — trùng idx_dni_dn, xem mục 47)


--
-- Name: idx_dni_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dni_product ON public.delivery_note_items USING btree (product_id);


--
-- Name: idx_ist_location; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ist_location ON public.inventory_stock USING btree (location_id);


--
-- Name: idx_ist_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ist_po ON public.inventory_stock USING btree (prod_order_id);


--
-- Name: idx_ist_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ist_product ON public.inventory_stock USING btree (product_id);


--
-- Name: idx_itx_location; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_itx_location ON public.inventory_transactions USING btree (location_id);


--
-- Name: idx_itx_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_itx_product ON public.inventory_transactions USING btree (product_id);


--
-- Name: idx_itx_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_itx_ref ON public.inventory_transactions USING btree (ref_code);


--
-- Name: idx_obs_loc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_obs_loc ON public.outbound_slips USING btree (location_id);


--
-- Name: idx_obs_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_obs_po ON public.outbound_slips USING btree (prod_order_id);


--
-- Name: idx_obs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_obs_status ON public.outbound_slips USING btree (status);


--
-- Name: idx_obsl_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_obsl_product ON public.outbound_slip_lines USING btree (product_id);


--
-- Name: idx_obsl_slip; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_obsl_slip ON public.outbound_slip_lines USING btree (slip_id);


--
-- Name: idx_pa_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pa_product ON public.product_attachments USING btree (product_id, created_at DESC);


--
-- Name: idx_pmu_mat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pmu_mat ON public.production_material_usage USING btree (material_id);


--
-- Name: idx_pmu_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pmu_po ON public.production_material_usage USING btree (production_order_id);


--
-- Name: idx_po_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_customer ON public.production_orders USING btree (customer_id);


--
-- Name: idx_po_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_group ON public.production_orders USING btree (group_key);


--
-- Name: idx_po_machine; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_machine ON public.production_orders USING btree (machine_id);


--
-- Name: idx_po_notdel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_notdel ON public.production_orders USING btree (is_deleted) WHERE (is_deleted = false);


--
-- Name: idx_po_planned; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_planned ON public.production_orders USING btree (planned_date);


--
-- Name: idx_po_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_product ON public.production_orders USING btree (product_id);


--
-- Name: idx_po_so; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_so ON public.production_orders USING btree (sales_order_id);


--
-- Name: idx_po_soi; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_soi ON public.production_orders USING btree (sales_order_item_id);


--
-- Name: idx_po_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_po_status ON public.production_orders USING btree (status);


--
-- Name: idx_pom_mat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pom_mat ON public.production_order_materials USING btree (material_id);


--
-- Name: idx_pom_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pom_po ON public.production_order_materials USING btree (production_order_id);


--
-- Name: idx_products_area; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_area ON public.products USING btree (production_area);


--
-- Name: idx_products_attributes; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_attributes ON public.products USING gin (attributes);


--
-- Name: idx_products_code_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_code_trgm ON public.products USING btree (lower((product_code)::text));


--
-- Name: idx_products_name_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_name_trgm ON public.products USING btree (lower((product_name)::text));


--
-- Name: idx_products_not_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_not_deleted ON public.products USING btree (is_deleted) WHERE (is_deleted = false);


--
-- Name: idx_products_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_type ON public.products USING btree (product_type);


--
-- Name: idx_psteps_proc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_psteps_proc ON public.process_steps USING btree (process_id);


--
-- Name: idx_pt_machine; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pt_machine ON public.production_tasks USING btree (machine_id);


--
-- Name: idx_pt_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pt_po ON public.production_tasks USING btree (production_order_id);


--
-- Name: idx_soi_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_soi_order ON public.sales_order_items USING btree (sales_order_id);


--
-- Name: idx_soi_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_soi_product ON public.sales_order_items USING btree (product_id);


--
-- Name: idx_stock_product; Type: INDEX; Schema: public; Owner: -
--

-- (idx_stock_product: bỏ 2026-12-08 — trùng idx_ist_product, xem mục 47)


--
-- Name: idx_stock_speckey; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_stock_speckey ON public.inventory_stock USING btree (product_id, spec_key);


--
-- Name: idx_tasks_po; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tasks_po ON public.production_tasks USING btree (production_order_id);


--
-- Name: idx_users_role; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_role ON public.users USING btree (role_id);


--
-- Name: idx_ws_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ws_date ON public.work_schedules USING btree (work_date);


--
-- Name: idx_ws_emp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ws_emp ON public.work_schedules USING btree (employee_id);


--
-- Name: idx_ws_shift; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ws_shift ON public.work_schedules USING btree (shift_id);


--
-- Name: idx_zones_warehouse; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_zones_warehouse ON public.zones USING btree (warehouse_id);


--
-- Name: uq_stock_spec_lot; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_stock_spec_lot ON public.inventory_stock USING btree (product_id, location_id, spec_key, lot_code) NULLS NOT DISTINCT;


--
-- Name: boms trg_boms_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_boms_updated BEFORE UPDATE ON public.boms FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: customers trg_customers_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_customers_updated BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: employees trg_employees_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_employees_updated BEFORE UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: boms trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.boms FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('BOM', '5', 'bom_code');


--
-- Name: customers trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.customers FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('KH', '5', 'customer_code');


--
-- Name: delivery_notes trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.delivery_notes FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('PG', '5', 'note_code');


--
-- Name: employees trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.employees FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('NV', '5', 'employee_code');


--
-- Name: locations trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.locations FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('VT', '4', 'location_code');


--
-- Name: machines trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.machines FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('MC', '4', 'machine_code');


--
-- Name: production_orders trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.production_orders FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('LSX', '5', 'order_code');


--
-- Name: products trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.products FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('SP', '5', 'product_code');


--
-- Name: roles trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.roles FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('VT', '3', 'role_code');


--
-- Name: sales_orders trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.sales_orders FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('DH', '5', 'order_code');


--
-- Name: shifts trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.shifts FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('CA', '2', 'shift_code');


--
-- Name: tech_processes trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.tech_processes FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('QT', '4', 'process_code');


--
-- Name: warehouses trg_gen_code; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.warehouses FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('K', '3', 'warehouse_code');


--
-- Name: locations trg_locations_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_locations_updated BEFORE UPDATE ON public.locations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: machines trg_machines_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_machines_updated BEFORE UPDATE ON public.machines FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: production_orders trg_production_orders_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_production_orders_updated BEFORE UPDATE ON public.production_orders FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: products trg_products_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_products_updated BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: roles trg_roles_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_roles_updated BEFORE UPDATE ON public.roles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: sales_orders trg_sales_orders_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sales_orders_updated BEFORE UPDATE ON public.sales_orders FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: shifts trg_shifts_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_shifts_updated BEFORE UPDATE ON public.shifts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: production_tasks trg_tasks_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_tasks_updated BEFORE UPDATE ON public.production_tasks FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: tech_processes trg_tech_processes_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_tech_processes_updated BEFORE UPDATE ON public.tech_processes FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: users trg_users_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_users_updated BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: warehouses trg_warehouses_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_warehouses_updated BEFORE UPDATE ON public.warehouses FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: work_schedules trg_work_schedules_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_work_schedules_updated BEFORE UPDATE ON public.work_schedules FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: zones trg_zones_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_zones_updated BEFORE UPDATE ON public.zones FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: bom_lines bom_lines_bom_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bom_lines
    ADD CONSTRAINT bom_lines_bom_id_fkey FOREIGN KEY (bom_id) REFERENCES public.boms(id) ON DELETE CASCADE;


--
-- Name: bom_lines bom_lines_material_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bom_lines
    ADD CONSTRAINT bom_lines_material_id_fkey FOREIGN KEY (material_id) REFERENCES public.products(id);


--
-- Name: boms boms_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.boms
    ADD CONSTRAINT boms_process_id_fkey FOREIGN KEY (process_id) REFERENCES public.tech_processes(id);


--
-- Name: boms boms_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.boms
    ADD CONSTRAINT boms_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: delivery_note_items delivery_note_items_delivery_note_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_note_items
    ADD CONSTRAINT delivery_note_items_delivery_note_id_fkey FOREIGN KEY (delivery_note_id) REFERENCES public.delivery_notes(id) ON DELETE CASCADE;


--
-- Name: delivery_note_items delivery_note_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_note_items
    ADD CONSTRAINT delivery_note_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: delivery_notes delivery_notes_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id);


--
-- Name: delivery_notes delivery_notes_sales_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_sales_order_id_fkey FOREIGN KEY (sales_order_id) REFERENCES public.sales_orders(id);


--
-- Name: inventory_stock inventory_stock_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_stock
    ADD CONSTRAINT inventory_stock_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: inventory_stock inventory_stock_prod_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_stock
    ADD CONSTRAINT inventory_stock_prod_order_id_fkey FOREIGN KEY (prod_order_id) REFERENCES public.production_orders(id);


--
-- Name: inventory_stock inventory_stock_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_stock
    ADD CONSTRAINT inventory_stock_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: inventory_transactions inventory_transactions_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: inventory_transactions inventory_transactions_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: locations locations_warehouse_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES public.warehouses(id) ON DELETE CASCADE;


--
-- Name: locations locations_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.zones(id);


--
-- Name: outbound_slip_lines outbound_slip_lines_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slip_lines
    ADD CONSTRAINT outbound_slip_lines_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: outbound_slip_lines outbound_slip_lines_slip_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slip_lines
    ADD CONSTRAINT outbound_slip_lines_slip_id_fkey FOREIGN KEY (slip_id) REFERENCES public.outbound_slips(id) ON DELETE CASCADE;


--
-- Name: outbound_slips outbound_slips_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slips
    ADD CONSTRAINT outbound_slips_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: outbound_slips outbound_slips_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slips
    ADD CONSTRAINT outbound_slips_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: outbound_slips outbound_slips_prod_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_slips
    ADD CONSTRAINT outbound_slips_prod_order_id_fkey FOREIGN KEY (prod_order_id) REFERENCES public.production_orders(id) ON DELETE SET NULL;


--
-- Name: process_steps process_steps_input_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_steps
    ADD CONSTRAINT process_steps_input_product_id_fkey FOREIGN KEY (input_product_id) REFERENCES public.products(id);


--
-- Name: process_steps process_steps_machine_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_steps
    ADD CONSTRAINT process_steps_machine_id_fkey FOREIGN KEY (machine_id) REFERENCES public.machines(id);


--
-- Name: process_steps process_steps_output_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_steps
    ADD CONSTRAINT process_steps_output_product_id_fkey FOREIGN KEY (output_product_id) REFERENCES public.products(id);


--
-- Name: process_steps process_steps_process_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.process_steps
    ADD CONSTRAINT process_steps_process_id_fkey FOREIGN KEY (process_id) REFERENCES public.tech_processes(id) ON DELETE CASCADE;


--
-- Name: product_attachments product_attachments_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attachments
    ADD CONSTRAINT product_attachments_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: production_material_usage production_material_usage_material_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_material_usage
    ADD CONSTRAINT production_material_usage_material_id_fkey FOREIGN KEY (material_id) REFERENCES public.products(id);


--
-- Name: production_material_usage production_material_usage_production_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_material_usage
    ADD CONSTRAINT production_material_usage_production_order_id_fkey FOREIGN KEY (production_order_id) REFERENCES public.production_orders(id) ON DELETE CASCADE;


--
-- Name: production_order_materials production_order_materials_material_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_order_materials
    ADD CONSTRAINT production_order_materials_material_id_fkey FOREIGN KEY (material_id) REFERENCES public.products(id);


--
-- Name: production_order_materials production_order_materials_production_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_order_materials
    ADD CONSTRAINT production_order_materials_production_order_id_fkey FOREIGN KEY (production_order_id) REFERENCES public.production_orders(id) ON DELETE CASCADE;


--
-- Name: production_orders production_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id);


--
-- Name: production_orders production_orders_machine_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_machine_id_fkey FOREIGN KEY (machine_id) REFERENCES public.machines(id);


--
-- Name: production_orders production_orders_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: production_orders production_orders_sales_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_sales_order_id_fkey FOREIGN KEY (sales_order_id) REFERENCES public.sales_orders(id);


--
-- Name: production_orders production_orders_sales_order_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_orders
    ADD CONSTRAINT production_orders_sales_order_item_id_fkey FOREIGN KEY (sales_order_item_id) REFERENCES public.sales_order_items(id) ON DELETE SET NULL;


--
-- Name: production_tasks production_tasks_machine_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_tasks
    ADD CONSTRAINT production_tasks_machine_id_fkey FOREIGN KEY (machine_id) REFERENCES public.machines(id);


--
-- Name: production_tasks production_tasks_production_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_tasks
    ADD CONSTRAINT production_tasks_production_order_id_fkey FOREIGN KEY (production_order_id) REFERENCES public.production_orders(id) ON DELETE CASCADE;


--
-- Name: roles roles_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.roles(id) ON DELETE SET NULL;


--
-- Name: sales_order_items sales_order_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_order_items
    ADD CONSTRAINT sales_order_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: sales_order_items sales_order_items_sales_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_order_items
    ADD CONSTRAINT sales_order_items_sales_order_id_fkey FOREIGN KEY (sales_order_id) REFERENCES public.sales_orders(id) ON DELETE CASCADE;


--
-- Name: sales_orders sales_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales_orders
    ADD CONSTRAINT sales_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id);


--
-- Name: tech_processes tech_processes_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_processes
    ADD CONSTRAINT tech_processes_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: users users_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.roles(id);


--
-- Name: work_schedules work_schedules_employee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_schedules
    ADD CONSTRAINT work_schedules_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE;


--
-- Name: work_schedules work_schedules_shift_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_schedules
    ADD CONSTRAINT work_schedules_shift_id_fkey FOREIGN KEY (shift_id) REFERENCES public.shifts(id);


--
-- Name: zones zones_warehouse_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zones
    ADD CONSTRAINT zones_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES public.warehouses(id);


--
-- PostgreSQL database dump complete
--


--
-- =====================================================================
-- POST-MIGRATION (idempotent) — các đối tượng thêm sau khi phát triển,
-- chạy lại nhiều lần vô hại. Giữ ở CUỐI file để mọi bảng tham chiếu đã tồn tại.
-- =====================================================================
--

-- 1) Khớp nhân sự theo mã ID (KPI + phân công) — B4
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS assigned_worker_id uuid;
ALTER TABLE public.production_tasks  ADD COLUMN IF NOT EXISTS assigned_worker_id uuid;

-- 2) Ghi phế theo ngày (module Phế phẩm)
CREATE TABLE IF NOT EXISTS public.daily_scrap_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_name character varying NOT NULL,
  record_date date NOT NULL,
  note text,
  employee_id uuid REFERENCES public.employees(id),
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now(),
  CONSTRAINT daily_scrap_records_worker_date_key UNIQUE (worker_name, record_date)
);
CREATE TABLE IF NOT EXISTS public.daily_scrap_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id uuid NOT NULL REFERENCES public.daily_scrap_records(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  finished_qty numeric NOT NULL DEFAULT 0,
  scrap_qty numeric NOT NULL DEFAULT 0,
  CONSTRAINT daily_scrap_items_record_product_key UNIQUE (record_id, product_id)
);

-- 3) Kho Phế Phẩm: mở rộng CHECK warehouse_type + seed kho + 1 location
ALTER TABLE public.warehouses DROP CONSTRAINT IF EXISTS warehouses_warehouse_type_check;
ALTER TABLE public.warehouses ADD CONSTRAINT warehouses_warehouse_type_check
  CHECK ((warehouse_type)::text = ANY (ARRAY['NVL','BTP','TP','Phế liệu']::text[]));
INSERT INTO public.warehouses (name, warehouse_type)
  SELECT 'Kho Phế Phẩm', 'Phế liệu'
  WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE warehouse_type = 'Phế liệu');
INSERT INTO public.locations (warehouse_id, location_code, name)
  SELECT w.id, 'PHE-01', 'Khu phế phẩm'
  FROM public.warehouses w
  WHERE w.warehouse_type = 'Phế liệu'
    AND NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.warehouse_id = w.id);

-- 4) Đơn giá dòng hàng đơn bán (tính tổng tiền đơn hàng)
ALTER TABLE public.sales_order_items ADD COLUMN IF NOT EXISTS unit_price numeric DEFAULT 0;

-- 5) Phiếu giao hàng: SL thực tế giao + liên kết dòng đơn (để tính SL đã giao/còn lại, cập nhật trạng thái đơn)
ALTER TABLE public.delivery_note_items ADD COLUMN IF NOT EXISTS actual_quantity numeric;
ALTER TABLE public.delivery_note_items ADD COLUMN IF NOT EXISTS sales_order_item_id uuid REFERENCES public.sales_order_items(id);

-- 6) Phiếu giao hàng: thêm trạng thái "Bản nháp" (mặc định khi tạo) + "Giao hàng"
--    (nút Giao hàng tạo phiếu xuất kho "Giao hàng cho khách" + trừ tồn Kho Thành phẩm)
ALTER TABLE public.delivery_notes DROP CONSTRAINT IF EXISTS delivery_notes_status_check;
ALTER TABLE public.delivery_notes ADD CONSTRAINT delivery_notes_status_check
  CHECK ((status)::text = ANY (ARRAY['Bản nháp','Giao hàng','Đã xuất hóa đơn','Chờ thanh toán','Đã thanh toán 1 phần','Đã thanh toán','Đã hủy']::text[]));

-- 7) Module Tái chế (phế phẩm → cuộn PE): phiếu tái chế + các cuộn PE thu về.
--    Trước đây 2 bảng này tạo tay ngoài schema → DB dựng mới bị thiếu, module lỗi ngay.
CREATE TABLE IF NOT EXISTS public.recycling_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_code varchar(100) NOT NULL UNIQUE,
  status varchar(50) DEFAULT 'Chờ cân',
  export_date date,
  scrap_warehouse_id uuid,
  expected_qty numeric(15,3) DEFAULT 0,
  third_party_name varchar(255),
  internal_scrap_qty numeric(15,3) DEFAULT 0,
  mixed_scrap_qty numeric(15,3) DEFAULT 0,
  weighing_person varchar(100),
  weighing_time timestamp,
  total_received_qty numeric(15,3) DEFAULT 0,
  loss_qty numeric(15,3) DEFAULT 0,
  import_warehouse_id uuid,
  product_id uuid,
  note text,
  created_by varchar(100),
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now(),
  completed_at timestamp
);
CREATE TABLE IF NOT EXISTS public.recycling_rolls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid REFERENCES public.recycling_tickets(id) ON DELETE CASCADE,
  roll_code varchar(100) NOT NULL,
  pe_type varchar(100),
  weight numeric(15,3) DEFAULT 0,
  unit varchar(20) DEFAULT 'kg',
  note text,
  created_at timestamp DEFAULT now()
);


-- 8) Hiệu năng & toàn vẹn: index cho các cột FK hay join/lọc (giảm seq-scan trong
--    các subquery theo dòng), + cột ad-hoc của module Ghi phế (trước đây ALTER lúc chạy).
ALTER TABLE public.daily_scrap_records ADD COLUMN IF NOT EXISTS employee_id uuid REFERENCES public.employees(id);
ALTER TABLE public.daily_scrap_records ADD COLUMN IF NOT EXISTS recorder_name character varying;

-- (idx_dni_delivery_note: bỏ 2026-12-08 — trùng idx_dni_dn, xem mục 47)
CREATE INDEX IF NOT EXISTS idx_dni_sales_order_item     ON public.delivery_note_items (sales_order_item_id);
CREATE INDEX IF NOT EXISTS idx_dn_customer              ON public.delivery_notes (customer_id);
-- (idx_dn_sales_order: bỏ 2026-12-08 — trùng idx_dn_so, xem mục 47)
-- (idx_soi_sales_order: bỏ 2026-12-08 — trùng idx_soi_order, xem mục 47)
CREATE INDEX IF NOT EXISTS idx_soi_product              ON public.sales_order_items (product_id);
-- (idx_po_sales_order: bỏ 2026-12-08 — trùng idx_po_so, xem mục 47)
-- (idx_po_sales_order_item: bỏ 2026-12-08 — trùng idx_po_soi, xem mục 47)
CREATE INDEX IF NOT EXISTS idx_po_product               ON public.production_orders (product_id);
-- (idx_pt_production_order: bỏ 2026-11-13 — trùng idx_pt_po, xem mục 37)
CREATE INDEX IF NOT EXISTS idx_pt_assigned_worker_id    ON public.production_tasks (assigned_worker_id);
-- (idx_pom_production_order: bỏ 2026-12-08 — trùng idx_pom_po, xem mục 47)
-- (idx_pom_material: bỏ 2026-12-08 — trùng idx_pom_mat, xem mục 47)
-- (idx_stock_product: bỏ 2026-12-08 — trùng idx_ist_product, xem mục 47)
-- (idx_stock_location: bỏ 2026-12-08 — trùng idx_ist_location, xem mục 47)
-- (idx_trx_product: bỏ 2026-12-08 — trùng idx_itx_product, xem mục 47)
-- (idx_trx_ref_code: bỏ 2026-12-08 — trùng idx_itx_ref, xem mục 47)
-- (idx_osl_slip: bỏ 2026-12-08 — trùng idx_obsl_slip, xem mục 47)
-- (idx_os_prod_order: bỏ 2026-12-08 — trùng idx_obs_po, xem mục 47)
CREATE INDEX IF NOT EXISTS idx_recroll_ticket           ON public.recycling_rolls (ticket_id);
CREATE INDEX IF NOT EXISTS idx_dsi_record               ON public.daily_scrap_items (record_id);
CREATE INDEX IF NOT EXISTS idx_locations_warehouse      ON public.locations (warehouse_id);


-- 9) M50: xuất/chuyển kho theo FIFO cần biết lô vào vị trí kho LÚC NÀO (id là UUID ngẫu nhiên,
--    không phản ánh thứ tự nhập). Dòng tồn cũ: lấy lần "Nhập" sớm nhất trong sổ giao dịch, không có thì updated_at.
ALTER TABLE public.inventory_stock ADD COLUMN IF NOT EXISTS created_at timestamp with time zone;
UPDATE public.inventory_stock st
   SET created_at = COALESCE((
         SELECT MIN(t.created_at) FROM public.inventory_transactions t
          WHERE t.product_id = st.product_id AND t.location_id IS NOT DISTINCT FROM st.location_id
            AND t.spec_key = st.spec_key AND t.lot_code = st.lot_code AND t.trx_type = 'Nhập'),
         st.updated_at)
 WHERE st.created_at IS NULL;
ALTER TABLE public.inventory_stock ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE public.inventory_stock ALTER COLUMN created_at SET NOT NULL;

-- 10) Thiết kế cuộn BTP (Thổi → Cuộn SP-PE-TC → Cắt → Bao bì). Xem docs/ai/plans/2026-10-08-thiet-ke-cuon-btp.md
--     a) Cài đặt hệ thống dạng key/value
CREATE TABLE IF NOT EXISTS public.app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--     b) Sản phẩm cuộn MẶC ĐỊNH (điền sẵn ô "Sản phẩm đầu ra" dòng Thổi).
--        Ưu tiên SP00017 (cuộn bao bì ở PRD), fallback SP-PE-TC. Chỉ seed nếu chưa có.
INSERT INTO public.app_settings (key, value)
SELECT 'roll_product_id', to_jsonb(id::text) FROM public.products
WHERE product_code IN ('SP00017', 'SP-PE-TC') AND is_deleted = FALSE
ORDER BY (product_code = 'SP00017') DESC
LIMIT 1
ON CONFLICT (key) DO NOTHING;
--        (2026-11-23) Bỏ UPDATE đổi SP-PE-TC → SP00017: chạy lại mỗi lần deploy nên đè lựa chọn của người dùng.
--        Đã chạy xong trên PRD từ trước. Sản phẩm cuộn mặc định chỉ đổi ở màn Cài đặt.

--     b2) Sản phẩm đầu ra của từng dòng phân công (Thổi→cuộn vào BTP, Cắt→bao bì vào TP).
--         NULL = dùng mặc định (Thổi: roll_product_id; Cắt: sản phẩm của lệnh).
ALTER TABLE public.production_tasks ADD COLUMN IF NOT EXISTS output_product_id uuid REFERENCES public.products(id);

--     c) Ghi lại công đoạn Cắt đã trừ những lô cuộn nào (truy xuất + hoàn kho khi Admin hủy hoàn thành)
CREATE TABLE IF NOT EXISTS public.production_roll_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id),
  task_code varchar(40) NOT NULL,            -- khóa bền (production_tasks bị DELETE+INSERT mỗi lần lưu)
  roll_product_id uuid NOT NULL,
  location_id uuid NOT NULL,
  lot_code varchar(40) NOT NULL,             -- lô cuộn bị trừ (mã LSX đã thổi ra nó)
  spec_key text NOT NULL,
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  qty_used numeric(14,2) NOT NULL,           -- kg trừ để cắt
  qty_written_off numeric(14,2) NOT NULL DEFAULT 0, -- kg dư xóa do "đã hết cuộn"
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_roll_usage_task ON public.production_roll_usage (production_order_id, task_code);
CREATE INDEX IF NOT EXISTS idx_roll_usage_lot  ON public.production_roll_usage (lot_code);

-- 11) NVL MẶC ĐỊNH điền sẵn dòng đầu bảng NVL (Đơn hàng: khi chọn Hàng pha; LSX: bảng NVL cần cung cấp).
--     Chỉ là gợi ý, người dùng sửa/xóa/thêm bình thường. Theo chủ dự án: hạt nhựa nguyên sinh SP00003.
--     Chỉ seed nếu chưa có — đổi mã khác thì sửa trực tiếp giá trị trong app_settings, không cần sửa code.
INSERT INTO public.app_settings (key, value)
SELECT 'default_material_product_id', to_jsonb(id::text) FROM public.products
WHERE product_code = 'SP00003' AND is_deleted = FALSE
LIMIT 1
ON CONFLICT (key) DO NOTHING;

-- 12) Sinh mã tự động: CHỈ đếm mã đúng mẫu <tiền tố><số> (vd DH00021), bỏ qua mã lạ / mã test
--     (vd 'SO-TEST-1791372234109' trước đây làm phần số vượt kiểu int → KHÔNG tạo được đơn mới).
--     Dùng bigint để không tràn. Đồng bộ với lookupController.nextCode.
CREATE OR REPLACE FUNCTION public.gen_code_trg() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  prefix  text := TG_ARGV[0];
  width   int  := TG_ARGV[1]::int;
  colname text := TG_ARGV[2];
  cur     text;
  nextn   bigint;
  rec     jsonb;
BEGIN
  rec := to_jsonb(NEW);
  cur := rec->>colname;
  IF cur IS NULL OR cur = '' THEN
    EXECUTE format(
      'SELECT COALESCE(MAX(substr(%I, length($1) + 1)::bigint), 0) + 1 FROM %I
        WHERE left(%I, length($1)) = $1 AND substr(%I, length($1) + 1) ~ ''^[0-9]{1,18}$''',
      colname, TG_TABLE_NAME, colname, colname
    ) INTO nextn USING prefix;
    rec := jsonb_set(rec, ARRAY[colname], to_jsonb(prefix || lpad(nextn::text, width, '0')));
    NEW := jsonb_populate_record(NEW, rec);
  END IF;
  RETURN NEW;
END
$$;
-- 13) LỊCH SỬ THANH TOÁN của phiếu giao hàng: mỗi lần khách trả = 1 dòng (ngày, số tiền, hình thức, người thu).
--     delivery_notes.paid_amount = Σ các lần thu CHƯA hủy (tính lại ở backend, không nhập tay nữa).
--     Thu nhầm → HỦY lần thu (giữ dấu vết, có lý do), không xóa.
CREATE TABLE IF NOT EXISTS public.delivery_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_id uuid NOT NULL REFERENCES public.delivery_notes(id),
  pay_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  method varchar(30) NOT NULL DEFAULT 'Tiền mặt',   -- Tiền mặt | Chuyển khoản | Số dư đầu kỳ (chuyển dữ liệu cũ)
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_cancelled boolean NOT NULL DEFAULT false,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text
);
CREATE INDEX IF NOT EXISTS idx_delivery_payments_note ON public.delivery_payments (delivery_note_id);
--     Phiếu cũ đã có số đã trả → chuyển thành 1 lần thu "Số dư đầu kỳ" (chỉ làm 1 lần: phiếu chưa có lần thu nào)
INSERT INTO public.delivery_payments (delivery_note_id, pay_date, amount, method, note)
SELECT d.id, COALESCE(d.delivery_date, d.created_at::date), d.paid_amount, 'Số dư đầu kỳ',
       'Chuyển từ số tiền đã trả trước khi có lịch sử thanh toán'
FROM public.delivery_notes d
WHERE d.paid_amount > 0 AND d.is_deleted = FALSE
  AND NOT EXISTS (SELECT 1 FROM public.delivery_payments p WHERE p.delivery_note_id = d.id);

-- 14) TỒN KHO KHÔNG ÂM + SỔ CÁI CÓ DẤU (RC1 / RC3)
--     a) Sổ cái: cột delta CÓ DẤU (+ nhập / − xuất). quantity giữ trị tuyệt đối như cũ (tương thích).
--        Trước đây "Điều chỉnh" chỉ lưu trị tuyệt đối → không biết tăng hay giảm → không đối soát được.
--        Dữ liệu cũ: chỉ điền được cho Nhập/Xuất; "Điều chỉnh" cũ để NULL (không suy được chiều).
ALTER TABLE public.inventory_transactions ADD COLUMN IF NOT EXISTS delta numeric(14,2);
UPDATE public.inventory_transactions SET delta = quantity  WHERE delta IS NULL AND trx_type = 'Nhập';
UPDATE public.inventory_transactions SET delta = -quantity WHERE delta IS NULL AND trx_type = 'Xuất';
--     b) Lưới an toàn cuối ở CSDL: tồn không được âm. Chỉ bật khi KHÔNG còn dòng âm
--        (còn thì báo NOTICE, bỏ qua — xử lý số âm trước rồi chạy lại migrate).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_quantity_nonneg') THEN
    IF EXISTS (SELECT 1 FROM public.inventory_stock WHERE quantity < 0) THEN
      RAISE NOTICE 'BỎ QUA CHECK quantity >= 0: còn % dòng tồn âm — xử lý trước rồi chạy lại migrate.',
        (SELECT COUNT(*) FROM public.inventory_stock WHERE quantity < 0);
    ELSE
      ALTER TABLE public.inventory_stock ADD CONSTRAINT inventory_stock_quantity_nonneg CHECK (quantity >= 0);
    END IF;
  END IF;
END $$;

-- 15) PHIẾU THANH TOÁN — khách trả 1 cục, KHÔNG theo từng phiếu giao.
--     Mỗi phiếu thanh toán được tự PHÂN BỔ vào các phiếu giao còn nợ của khách, CŨ NHẤT TRƯỚC (FIFO).
--     Mỗi phần phân bổ = 1 dòng delivery_payments có receipt_id → paid_amount + trạng thái phiếu giao tính như cũ.
--     Trả dư → phần chưa phân bổ là TIỀN TRẢ TRƯỚC, tự trừ vào phiếu giao mới khi giao hàng.
--     Hủy phiếu thanh toán → hủy mọi phần phân bổ của nó (giữ dấu vết), rồi phân bổ lại cho khách.
CREATE TABLE IF NOT EXISTS public.payment_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_code varchar(20),
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  pay_date date NOT NULL DEFAULT CURRENT_DATE,     -- ngày thanh toán
  invoice_date date,                               -- ngày xuất hóa đơn
  invoice_no varchar(60),                          -- số hóa đơn
  payer_name varchar(150),                         -- người thanh toán (phía khách)
  method varchar(30) NOT NULL DEFAULT 'Chuyển khoản', -- Tiền mặt | Chuyển khoản
  content text,                                    -- nội dung thanh toán
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  sales_order_ids uuid[] NOT NULL DEFAULT '{}',    -- số đơn hàng tham chiếu (không ảnh hưởng cách trừ nợ)
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  is_cancelled boolean NOT NULL DEFAULT false,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_receipts_code ON public.payment_receipts (receipt_code);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_customer ON public.payment_receipts (customer_id);
DROP TRIGGER IF EXISTS trg_gen_code ON public.payment_receipts;
CREATE TRIGGER trg_gen_code BEFORE INSERT ON public.payment_receipts FOR EACH ROW EXECUTE FUNCTION public.gen_code_trg('PTT', '5', 'receipt_code');
--     Phần phân bổ của phiếu thanh toán vào từng phiếu giao (NULL = lần thu cũ trước khi có phiếu thanh toán)
ALTER TABLE public.delivery_payments ADD COLUMN IF NOT EXISTS receipt_id uuid REFERENCES public.payment_receipts(id);
CREATE INDEX IF NOT EXISTS idx_delivery_payments_receipt ON public.delivery_payments (receipt_id);
--     Ngưỡng công nợ — đổi trực tiếp trong app_settings, không cần sửa code. Chỉ seed nếu chưa có.
--     debt_bad_days: phiếu giao còn nợ quá N ngày (tính từ ngày giao) → khách NỢ XẤU (cảnh báo)
--     debt_limit_amount: tổng nợ VƯỢT số này → KHÔNG cho tạo phiếu giao mới cho khách
INSERT INTO public.app_settings (key, value) VALUES ('debt_bad_days', '30'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO public.app_settings (key, value) VALUES ('debt_limit_amount', '300000000'::jsonb) ON CONFLICT (key) DO NOTHING;

-- 16) ĐỒNG BỘ đã trả + trạng thái thanh toán của phiếu giao (dữ liệu cũ: "Số dư đầu kỳ" chuyển ở mục 13
--     chỉ ghi lần thu, KHÔNG cập nhật trạng thái → vd phiếu đã thu 1 phần vẫn để "Giao hàng").
--     Cùng quy tắc với receivables.recomputePaid. Idempotent: chạy lại không đổi gì nếu đã khớp.
UPDATE public.delivery_notes d
   SET paid_amount = s.paid, updated_at = now()
  FROM (SELECT dn.id, COALESCE(SUM(p.amount) FILTER (WHERE p.is_cancelled = FALSE), 0) AS paid
          FROM public.delivery_notes dn LEFT JOIN public.delivery_payments p ON p.delivery_note_id = dn.id
         WHERE dn.is_deleted = FALSE GROUP BY dn.id) s
 WHERE d.id = s.id AND d.paid_amount IS DISTINCT FROM s.paid;
UPDATE public.delivery_notes
   SET status = CASE
         WHEN paid_amount > 0.005 AND paid_amount >= total_amount - 0.005 THEN 'Đã thanh toán'
         WHEN paid_amount > 0.005 THEN 'Đã thanh toán 1 phần'
         ELSE 'Chờ thanh toán' END,
       updated_at = now()
 WHERE is_deleted = FALSE
   AND status IN ('Giao hàng', 'Đã xuất hóa đơn', 'Chờ thanh toán', 'Đã thanh toán 1 phần', 'Đã thanh toán')
   AND status IS DISTINCT FROM CASE
         WHEN paid_amount > 0.005 AND paid_amount >= total_amount - 0.005 THEN 'Đã thanh toán'
         WHEN paid_amount > 0.005 THEN 'Đã thanh toán 1 phần'
         WHEN status IN ('Đã thanh toán 1 phần', 'Đã thanh toán') THEN 'Chờ thanh toán'
         ELSE status END;

-- 17) ĐƠN HÀNG CÓ / KHÔNG VAT — tick "Có VAT 8%" ở form đơn hàng. Mặc định TRUE: mọi đơn cũ giữ cách hiển thị
--     cũ (sau VAT = trước VAT × 1,08). FALSE: sau VAT = thành tiền (không cộng 8%).
--     Chỉ ảnh hưởng phần HIỂN THỊ tiền sau VAT của đơn; phiếu giao / công nợ vẫn tính theo tiền trước VAT như cũ.
ALTER TABLE public.sales_orders ADD COLUMN IF NOT EXISTS has_vat boolean NOT NULL DEFAULT true;

-- 18) SẢN PHẨM NHẬN CUỘN PE TÁI CHẾ — phiếu tái chế "Hoàn thành" nhập cuộn PE vào SP này.
--     Trước đây tra theo tên 'Cuộn PE' + loại 'Bán thành phẩm' → không khớp SP nào, phiếu không bao giờ hoàn thành.
--     Mặc định SP00014 "Cuộn PE". Đổi SP: UPDATE app_settings. Idempotent: đã có thì giữ nguyên.
INSERT INTO public.app_settings (key, value)
SELECT 'recycled_pe_product_id', to_jsonb(id::text) FROM public.products
WHERE product_code = 'SP00014' AND is_deleted = FALSE
LIMIT 1
ON CONFLICT (key) DO NOTHING;

-- 19) MÃ CHỨNG TỪ KHÔNG TRÙNG KHI TẠO ĐỒNG THỜI (D1) — trước đây MAX(số)+1 không khóa: 5 đơn tạo cùng lúc
--     → 3 đơn lỗi "order_code already exists". Nay khóa theo tên bảng (pg_advisory_xact_lock, tự nhả khi
--     transaction kết thúc) trước khi tính MAX → lần sau chờ lần trước xong và thấy mã vừa cấp.
--     Cùng khóa 'code:<bảng>' với backend/src/core/lib/codes.js (mã PXK / TC- tính trong code).
--     Không đổi định dạng mã. Idempotent (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.gen_code_trg() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  prefix  text := TG_ARGV[0];
  width   int  := TG_ARGV[1]::int;
  colname text := TG_ARGV[2];
  cur     text;
  nextn   bigint;
  rec     jsonb;
BEGIN
  rec := to_jsonb(NEW);
  cur := rec->>colname;
  IF cur IS NULL OR cur = '' THEN
    PERFORM pg_advisory_xact_lock(hashtext('code:' || TG_TABLE_NAME));
    EXECUTE format(
      'SELECT COALESCE(MAX(substr(%I, length($1) + 1)::bigint), 0) + 1 FROM %I
        WHERE left(%I, length($1)) = $1 AND substr(%I, length($1) + 1) ~ ''^[0-9]{1,18}$''',
      colname, TG_TABLE_NAME, colname, colname
    ) INTO nextn USING prefix;
    rec := jsonb_set(rec, ARRAY[colname], to_jsonb(prefix || lpad(nextn::text, width, '0')));
    NEW := jsonb_populate_record(NEW, rec);
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------
-- [mobile-api] Thu hồi phiên đăng nhập (JWT) — cần chạy `npm run migrate` khi đưa lên PRD
--  - users.token_version: tăng khi đổi mật khẩu → mọi phiên cũ của tài khoản đó hết hiệu lực ngay.
--  - revoked_tokens: phiên (jti) đã đăng xuất; giữ tới lúc token tự hết hạn rồi dọn.
-- ---------------------------------------------------------------------
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS public.revoked_tokens (
  jti        text PRIMARY KEY,
  user_id    uuid,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS revoked_tokens_expires_idx ON public.revoked_tokens (expires_at);

-- ---------------------------------------------------------------------
-- 20) QA KHO (K-05): dòng phiếu xuất ghi THÔNG SỐ đã chọn (màu / kích thước…) để lúc xác nhận trừ đúng
--     dòng tồn. NULL = không chỉ định (phiếu cũ, phiếu NVL của lệnh SX). Cần `npm run migrate` khi đưa lên PRD.
-- ---------------------------------------------------------------------
ALTER TABLE public.outbound_slip_lines ADD COLUMN IF NOT EXISTS spec_key text;

-- ---------------------------------------------------------------------
-- 21) QA KHO đợt P2/P3. Cần `npm run migrate` khi đưa lên PRD.
--  a) K-16: sổ cái ghi NGƯỜI THỰC HIỆN (applyStock tự lấy từ phiên đăng nhập).
ALTER TABLE public.inventory_transactions ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE public.inventory_transactions ADD COLUMN IF NOT EXISTS created_by_name character varying(150);
--  b) K-19: chuyển kho có loại giao dịch RIÊNG 'Chuyển kho' (delta có dấu: − kho nguồn, + kho đích)
--     → báo cáo nhập-xuất không bị thổi phồng. Đổi luôn dữ liệu chuyển kho cũ (ghi chú "Chuyển kho →/←").
ALTER TABLE public.inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_trx_type_check;
ALTER TABLE public.inventory_transactions ADD CONSTRAINT inventory_transactions_trx_type_check
  CHECK (trx_type IN ('Nhập', 'Xuất', 'Điều chỉnh', 'Chuyển kho'));
UPDATE public.inventory_transactions
   SET delta = COALESCE(delta, CASE WHEN trx_type = 'Xuất' THEN -quantity ELSE quantity END),
       trx_type = 'Chuyển kho'
 WHERE trx_type IN ('Nhập', 'Xuất') AND (note LIKE 'Chuyển kho →%' OR note LIKE 'Chuyển kho ←%');
--  c) K-11: dòng phiếu xuất ghi ĐÚNG vị trí đã trừ (giao hàng lấy từ nhiều vị trí / nhiều lô).
ALTER TABLE public.outbound_slip_lines ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES public.locations(id);
--  d) K-10: dòng phân công ghi vị trí kho ĐÃ NHẬP đầu ra → "Hủy hoàn thành" hoàn đúng chỗ dù cấu hình kho đã đổi.
ALTER TABLE public.production_tasks ADD COLUMN IF NOT EXISTS posted_location_id uuid REFERENCES public.locations(id);
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- 22) K-12: KHÁCH TRẢ HÀNG — phiếu trả (TH00001…) gắn phiếu giao; mỗi dòng trả trỏ về đúng giao dịch xuất
--     (sản phẩm · lô · thông số · vị trí) đã trừ khi giao, nhập lại vào vị trí người nhập chọn (mặc định chỗ đã xuất).
--     Cần `npm run migrate` khi đưa lên PRD.
ALTER TABLE public.outbound_slips ADD COLUMN IF NOT EXISTS delivery_note_id uuid REFERENCES public.delivery_notes(id);
-- Phiếu xuất cũ của giao hàng: nối theo ghi chú "Giao hàng phiếu <mã>" / "Giao hàng phiếu <mã> · <khách>"
UPDATE public.outbound_slips s SET delivery_note_id = d.id
  FROM public.delivery_notes d
 WHERE s.delivery_note_id IS NULL AND s.purpose = 'Giao hàng cho khách'
   AND (s.note = 'Giao hàng phiếu ' || d.note_code OR s.note LIKE 'Giao hàng phiếu ' || d.note_code || ' · %');
CREATE INDEX IF NOT EXISTS idx_os_delivery_note ON public.outbound_slips (delivery_note_id);

CREATE TABLE IF NOT EXISTS public.delivery_returns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_code      character varying(30) NOT NULL UNIQUE,
  delivery_note_id uuid NOT NULL REFERENCES public.delivery_notes(id),
  return_date      date NOT NULL DEFAULT CURRENT_DATE,
  note             text,
  created_by       uuid,
  created_by_name  character varying(150),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dr_delivery_note ON public.delivery_returns (delivery_note_id);
CREATE TABLE IF NOT EXISTS public.delivery_return_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id    uuid NOT NULL REFERENCES public.delivery_returns(id) ON DELETE CASCADE,
  source_trx_id uuid NOT NULL REFERENCES public.inventory_transactions(id),
  product_id   uuid NOT NULL REFERENCES public.products(id),
  quantity     numeric(14,2) NOT NULL CHECK (quantity > 0),
  unit         character varying(30),
  lot_code     character varying DEFAULT '' NOT NULL,
  spec_key     text,
  location_id  uuid NOT NULL REFERENCES public.locations(id)
);
CREATE INDEX IF NOT EXISTS idx_dri_return ON public.delivery_return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_dri_source ON public.delivery_return_items (source_trx_id);
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- 23) THÔNG SỐ LỆNH SX LỆCH VỚI ĐƠN HÀNG (2026-10-21). Form Lệnh SX cũ lưu kiểu "Rộng × Dài" gộp vào ô Chiều dài
--     và không có Số lớp → mỗi lần Sửa/Lưu, thông số lệnh bị ghi lệch so với dòng đơn; hàng nhập kho mang thông số
--     lệch → phiếu giao (lọc đúng thông số của đơn) không thấy hàng. Code đã sửa (form dùng 5 thông số riêng,
--     lệnh tạo từ đơn kế thừa thông số). Khối này đồng bộ DỮ LIỆU CŨ theo quy tắc:
--       lệnh SX gắn dòng đơn CÓ thông số → lấy thông số của dòng đơn; mọi dòng tồn / sổ cái / cuộn đã dùng /
--       dòng phiếu xuất có LÔ = mã lệnh đó đổi theo (dòng tồn trùng khóa thì GỘP số lượng).
--     Dòng đơn không có thông số → giữ nguyên thông số của lệnh. Chạy lại nhiều lần không đổi gì thêm.
--     (2026-11-23) ĐÃ BỎ khối đồng bộ: chạy lại mỗi lần deploy sẽ âm thầm đổi thông số lệnh + chuyển tồn kho / sổ cái
--     khi thông số lệnh khác dòng đơn. Đã chạy xong trên PRD (2026-10-21); code hiện tại đã kế thừa thông số đúng.
-- ---------------------------------------------------------------------

-- 24) CHUẨN HÓA TÊN THÔNG SỐ (2026-10-21): khóa cũ "Chiều ngang" → "Chiều ngang (Rộng)" trong cột specs.
--     Chỉ đổi TÊN khóa, giữ nguyên giá trị; spec_key KHÔNG đổi (vị trí chiều ngang trong spec_key đã đúng).
--     Chạy lại nhiều lần không sao; dòng đã có khóa mới thì giữ khóa mới, chỉ bỏ khóa cũ.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_stock','inventory_transactions','sales_order_items',
                           'production_orders','delivery_note_items','production_roll_usage'] LOOP
    EXECUTE format($f$
      UPDATE public.%I
         SET specs = (specs - 'Chiều ngang')
                     || CASE WHEN specs ? 'Chiều ngang (Rộng)' THEN '{}'::jsonb
                             ELSE jsonb_build_object('Chiều ngang (Rộng)', specs->'Chiều ngang') END
       WHERE specs ? 'Chiều ngang'$f$, t);
  END LOOP;
END $$;
-- ---------------------------------------------------------------------

-- 25) ĐỢT 5 (2026-10-21): CÀI ĐẶT HỆ THỐNG + THỐNG NHẤT TÊN NHÀ MÁY
--  a) Ghi sẵn cài đặt mặc định = giá trị trước đây gắn cứng trong code (KHÔNG ghi đè nếu đã có).
--     Danh sách đầy đủ + kiểm giá trị: backend/src/core/lib/settings.js (DEFS).
INSERT INTO public.app_settings (key, value) VALUES
  ('vat_percent', '8'), ('urgent_days', '5'), ('priority_top', '5'), ('scrap_alert_percent', '5'),
  ('schedule_lock_days', '3'), ('near_min_percent', '120')
ON CONFLICT (key) DO NOTHING;
--     (P2-10, 2026-12-08: đã GỠ 4 dòng company_name/tax/address/phone khỏi đây — chúng ghi thông tin của
--      khách hiện tại vào MỌI CSDL, kể cả CSDL mới của khách khác. CSDL đã chạy mục này từ 2026-10-21 vẫn
--      GIỮ các dòng đã ghi (không xóa). Lưu ý: giá trị ghi ở đây từng KHÁC mặc định trong code — MST
--      0316748578 / địa chỉ Quận 12 — nên PRD có thể đang in giá trị này; xem D25.)
--  b) Kho: danh sách nhà máy thống nhất "Nhà máy thổi" / "Nhà máy cắt" (như Máy / Nhân viên).
--     Kho đang ghi "Nhà máy 1/2/3" (giá trị cũ, không dùng cho phân quyền) → để trống (chủ dự án chốt).
--     (2026-11-23) Đã bỏ UPDATE xóa nhà máy "Nhà máy 1/2/3" — đã chạy trên PRD, không chạy lại mỗi lần deploy.
-- ---------------------------------------------------------------------

-- 31) NỢ ĐẦU KỲ (2026-10-26): chốt sổ công nợ cũ — mỗi khách 1 dòng (ngày chốt, tổng nợ, đã trả).
--   Còn nợ đầu kỳ = tổng nợ − đã trả, coi là khoản nợ CŨ NHẤT của khách → Phiếu thanh toán trừ vào đây trước
--   (phần trừ ghi ở opening_balance_payments). Đã trả > tổng nợ → phần dư là tiền trả trước, trừ vào phiếu giao
--   bằng delivery_payments.from_opening = TRUE. Không tính doanh thu, không đụng kho.
CREATE TABLE IF NOT EXISTS public.customer_opening_balances (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL UNIQUE REFERENCES public.customers(id),
  cutoff_date date NOT NULL,
  total_debt  numeric(18,2) NOT NULL DEFAULT 0 CHECK (total_debt >= 0),
  paid_before numeric(18,2) NOT NULL DEFAULT 0 CHECK (paid_before >= 0),
  note        text,
  created_by  uuid REFERENCES public.users(id),
  updated_by  uuid REFERENCES public.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.opening_balance_payments (
  id          bigserial PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  receipt_id  uuid NOT NULL REFERENCES public.payment_receipts(id),
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS opening_balance_payments_cust_idx ON public.opening_balance_payments(customer_id);
CREATE INDEX IF NOT EXISTS opening_balance_payments_rcpt_idx ON public.opening_balance_payments(receipt_id);
ALTER TABLE public.delivery_payments ADD COLUMN IF NOT EXISTS from_opening boolean NOT NULL DEFAULT FALSE;
-- ---------------------------------------------------------------------

-- 32) PHIẾU TRẢ VỀ KHO (2026-11-05): trả NVL thừa / hủy LSX (TNVL…), đảo phiếu xuất nhầm (DPX…).
--   Mỗi dòng trỏ về giao dịch "Xuất" gốc để không trả vượt phần đã xuất và truy được phiếu gốc.
CREATE TABLE IF NOT EXISTS public.material_returns (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_code         varchar(30) NOT NULL UNIQUE,
  production_order_id uuid REFERENCES public.production_orders(id),
  reason              varchar(100) NOT NULL,
  note                text,
  created_by          uuid,
  created_by_name     varchar(150),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.material_return_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id     uuid NOT NULL REFERENCES public.material_returns(id) ON DELETE CASCADE,
  source_trx_id uuid NOT NULL REFERENCES public.inventory_transactions(id),
  product_id    uuid NOT NULL REFERENCES public.products(id),
  quantity      numeric(14,2) NOT NULL CHECK (quantity > 0),
  location_id   uuid REFERENCES public.locations(id)
);
CREATE INDEX IF NOT EXISTS idx_mr_order ON public.material_returns (production_order_id);
CREATE INDEX IF NOT EXISTS idx_mri_return ON public.material_return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_mri_source ON public.material_return_items (source_trx_id);
-- ---------------------------------------------------------------------

-- 33) ĐƠN VỊ VIẾT HOA (2026-11-05): đưa dữ liệu về KG, CÁI… và trigger giữ viết hoa cho mọi đường ghi.
CREATE OR REPLACE FUNCTION public.trg_unit_upper() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.unit := NULLIF(UPPER(TRIM(NEW.unit)), '');
  RETURN NEW;
END $fn$;
CREATE OR REPLACE FUNCTION public.trg_output_unit_upper() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.output_unit := NULLIF(UPPER(TRIM(NEW.output_unit)), '');
  RETURN NEW;
END $fn$;
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bom_lines','delivery_note_items','delivery_return_items','inventory_stock','outbound_slip_lines',
    'production_material_usage','production_order_materials','production_orders','products','recycling_rolls','sales_order_items'] LOOP
    EXECUTE format('UPDATE public.%I SET unit = NULLIF(UPPER(TRIM(unit)), '''') WHERE unit IS DISTINCT FROM NULLIF(UPPER(TRIM(unit)), '''')', t);
    EXECUTE format('DROP TRIGGER IF EXISTS unit_upper ON public.%I', t);
    EXECUTE format('CREATE TRIGGER unit_upper BEFORE INSERT OR UPDATE OF unit ON public.%I FOR EACH ROW EXECUTE FUNCTION public.trg_unit_upper()', t);
  END LOOP;
  -- CM không phải đơn vị tính (chỉ là kích thước cuộn) — các dòng ghi nhầm đưa về KG
  FOREACH t IN ARRAY ARRAY['bom_lines','delivery_note_items','delivery_return_items','inventory_stock','outbound_slip_lines',
    'production_material_usage','production_order_materials','production_orders','products','recycling_rolls','sales_order_items'] LOOP
    EXECUTE format('UPDATE public.%I SET unit = ''KG'' WHERE unit = ''CM''', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['boms','process_steps'] LOOP
    EXECUTE format('UPDATE public.%I SET output_unit = NULLIF(UPPER(TRIM(output_unit)), '''') WHERE output_unit IS DISTINCT FROM NULLIF(UPPER(TRIM(output_unit)), '''')', t);
    EXECUTE format('DROP TRIGGER IF EXISTS output_unit_upper ON public.%I', t);
    EXECUTE format('CREATE TRIGGER output_unit_upper BEFORE INSERT OR UPDATE OF output_unit ON public.%I FOR EACH ROW EXECUTE FUNCTION public.trg_output_unit_upper()', t);
  END LOOP;
END $do$;
-- ---------------------------------------------------------------------

-- 34) SỔ CÁI LƯU ĐƠN VỊ (2026-11-05): mỗi giao dịch ghi ĐVT lúc phát sinh. Dữ liệu cũ lấy theo dòng tồn, không có thì theo sản phẩm.
ALTER TABLE public.inventory_transactions ADD COLUMN IF NOT EXISTS unit character varying(30);
UPDATE public.inventory_transactions t SET unit = COALESCE(
    (SELECT NULLIF(s.unit, '') FROM public.inventory_stock s
      WHERE s.product_id = t.product_id AND s.location_id IS NOT DISTINCT FROM t.location_id AND s.spec_key = t.spec_key AND s.lot_code = t.lot_code),
    (SELECT p.unit FROM public.products p WHERE p.id = t.product_id))
  WHERE t.unit IS NULL;
DROP TRIGGER IF EXISTS unit_upper ON public.inventory_transactions;
CREATE TRIGGER unit_upper BEFORE INSERT OR UPDATE OF unit ON public.inventory_transactions FOR EACH ROW EXECUTE FUNCTION public.trg_unit_upper();
-- ---------------------------------------------------------------------

-- 35) KHÁCH TRẢ HÀNG TRỪ CÔNG NỢ (2026-11-05): tổng tiền phiếu giao giảm theo giá trị hàng trả.
--   returned_amount giữ phần đã trừ, để sửa dòng phiếu sau đó không làm mất. Phiếu trả lập trước mục này không tự trừ.
ALTER TABLE public.delivery_notes ADD COLUMN IF NOT EXISTS returned_amount numeric(16,2) NOT NULL DEFAULT 0;
ALTER TABLE public.delivery_returns ADD COLUMN IF NOT EXISTS amount numeric(16,2) NOT NULL DEFAULT 0;
ALTER TABLE public.delivery_return_items ADD COLUMN IF NOT EXISTS unit_price numeric(16,2) NOT NULL DEFAULT 0;
ALTER TABLE public.delivery_return_items ADD COLUMN IF NOT EXISTS amount numeric(16,2) NOT NULL DEFAULT 0;
--   Số đã giao của đơn = SL giao − returned_qty
ALTER TABLE public.delivery_note_items ADD COLUMN IF NOT EXISTS returned_qty numeric(14,2) NOT NULL DEFAULT 0;
-- ---------------------------------------------------------------------

-- 36) PHIẾU XUẤT KHO (2026-11-09): ghi chú từng dòng phiếu giao + thông tin công ty mới.
--   M1. Ghi chú dòng (null được). Giới hạn 200 ký tự kiểm ở backend (cleanItemNote), không CHECK ở DB.
--       Gỡ: ALTER TABLE public.delivery_note_items DROP COLUMN note;
ALTER TABLE public.delivery_note_items ADD COLUMN IF NOT EXISTS note text;
--   M3. Đổi tên/địa chỉ công ty CHỈ KHI đang đúng giá trị mặc định cũ (không ghi đè chỉnh tay; chạy lại an toàn).
-- [M3-BEGIN]
-- (2026-11-23) BỎ hẳn các UPDATE tên / địa chỉ công ty: khối này chạy lại MỖI lần deploy nên đã ghi đè giá trị
--   người dùng sửa trong Cài đặt (tên "XNK" bị đổi về tên cũ). Đã chạy xong trên PRD từ trước → không cần nữa.
--   Thông tin công ty chỉ sửa ở màn Cài đặt hệ thống; migrate chỉ INSERT … ON CONFLICT DO NOTHING (mục 25).
-- [M3-END]
-- ---------------------------------------------------------------------

-- 37) KẾ HOẠCH CHUYỂN KỲ (2026-11-13): lưu ngày hoàn thành / ngày hủy của lệnh SX để biết lệnh còn mở ở đầu kỳ.
--   Ghi bằng trigger → mọi cửa đổi trạng thái (API, recomputeOrder, sửa tay) đều có ngày.
--   Gỡ: DROP TRIGGER po_status_dates ON public.production_orders; DROP FUNCTION public.trg_po_status_dates();
--       ALTER TABLE public.production_orders DROP COLUMN completed_at, DROP COLUMN cancelled_at;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
CREATE OR REPLACE FUNCTION public.trg_po_status_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'Hoàn thành' THEN NEW.completed_at := COALESCE(NEW.completed_at, now());
    ELSE NEW.completed_at := NULL; END IF;
    IF NEW.status = 'Đã hủy' THEN NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());
    ELSE NEW.cancelled_at := NULL; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS po_status_dates ON public.production_orders;
CREATE TRIGGER po_status_dates BEFORE INSERT OR UPDATE OF status ON public.production_orders
  FOR EACH ROW EXECUTE FUNCTION public.trg_po_status_dates();
--   Dữ liệu cũ (ƯỚC LƯỢNG cho lệnh trước 2026-11-13). Không dùng po.updated_at: đã bị cập nhật hàng loạt nên không phản ánh ngày xong.
--     Hoàn thành → lần cuối một công đoạn của lệnh hoàn thành; không có → ngày tạo lệnh.
--     Đã hủy     → lần cuối một công đoạn của lệnh được cập nhật; không có → ngày tạo lệnh.
--   Chỉ điền ô trống → chạy lại an toàn. DB đã điền theo cách cũ: xem migrations/manual/2026-11-13_*.sql
--   Tắt tạm trigger updated_at: điền ngày ước lượng KHÔNG được làm đổi updated_at của lệnh.
ALTER TABLE public.production_orders DISABLE TRIGGER trg_production_orders_updated;
UPDATE public.production_orders po SET completed_at = COALESCE(
    (SELECT MAX(t.updated_at) FROM public.production_tasks t WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành'), po.created_at)
  WHERE po.status = 'Hoàn thành' AND po.completed_at IS NULL;
UPDATE public.production_orders po SET cancelled_at = COALESCE(
    (SELECT MAX(t.updated_at) FROM public.production_tasks t WHERE t.production_order_id = po.id), po.created_at)
  WHERE po.status = 'Đã hủy' AND po.cancelled_at IS NULL;
ALTER TABLE public.production_orders ENABLE TRIGGER trg_production_orders_updated;
--   Index cho periodOutput / công đoạn cuối (FINAL_STAGE: EXISTS theo (lệnh, stage); cộng task hoàn thành theo lệnh)
CREATE INDEX IF NOT EXISTS idx_pt_po_stage ON public.production_tasks (production_order_id, stage);
CREATE INDEX IF NOT EXISTS idx_pt_po_stage_done ON public.production_tasks (production_order_id, stage)
  INCLUDE (updated_at, actual_qty, quantity) WHERE status = 'Hoàn thành';
--   Bỏ 2 index trùng (cùng cột production_order_id với idx_pt_po) — chỉ làm chậm ghi phân công, không đổi kết quả.
DROP INDEX IF EXISTS public.idx_tasks_po;
DROP INDEX IF EXISTS public.idx_pt_production_order;
-- 38) TỒN KHO THEO CUỘN (2026-11-13): mỗi dòng Thổi/Cắt có mã cuộn cố định {LSX}_{1|2}_{xxx};
--   lô LSX trong tồn kho có các cuộn con. Tổng còn của cuộn ≤ số lô; phần chênh = "Không rõ cuộn" (tính khi đọc).
--   Logic cuộn chỉ ở backend/src/core/lib/rolls.js (gọi từ applyStock, cùng transaction). Dữ liệu cũ KHÔNG chuyển đổi.
--   Gỡ (chạy tay): DROP TABLE public.inventory_rolls; DROP TABLE public.production_roll_counters;
--       ALTER TABLE public.production_tasks DROP COLUMN roll_code; ALTER TABLE public.production_roll_usage DROP COLUMN roll_code;
CREATE TABLE IF NOT EXISTS public.inventory_rolls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  location_id uuid REFERENCES public.locations(id),
  spec_key text NOT NULL,
  lot_code varchar(40) NOT NULL,
  roll_code varchar(60) NOT NULL,
  stage smallint NOT NULL CHECK (stage IN (1, 2)),       -- 1 = Thổi (cuộn BTP), 2 = Cắt (bao bì TP)
  qty_initial numeric(14,2) NOT NULL DEFAULT 0 CHECK (qty_initial >= 0),
  qty_remaining numeric(14,2) NOT NULL DEFAULT 0 CONSTRAINT inventory_rolls_remaining_nonneg CHECK (qty_remaining >= 0),
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  task_code varchar(40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--   Một mã cuộn có thể nằm ở 2 lô khi chuyển kho một phần (tách cuộn) → duy nhất theo lô + mã.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_rolls_lot_code
  ON public.inventory_rolls (product_id, location_id, spec_key, lot_code, roll_code) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS idx_inventory_rolls_lot_code ON public.inventory_rolls (lot_code);
--   Bộ đếm bền "số lớn nhất đã cấp" theo LSX + công đoạn: xóa dòng không trả số, không dùng lại.
CREATE TABLE IF NOT EXISTS public.production_roll_counters (
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  stage smallint NOT NULL CHECK (stage IN (1, 2)),
  last_no integer NOT NULL DEFAULT 0,
  PRIMARY KEY (production_order_id, stage)
);
ALTER TABLE public.production_tasks ADD COLUMN IF NOT EXISTS roll_code varchar(60);
CREATE UNIQUE INDEX IF NOT EXISTS uq_production_tasks_roll_code ON public.production_tasks (roll_code) WHERE roll_code IS NOT NULL;
ALTER TABLE public.production_roll_usage ADD COLUMN IF NOT EXISTS roll_code varchar(60); -- NULL = phần "Không rõ cuộn"
--   Sổ cuộn theo giao dịch kho (cổng B 2026-11-17): mỗi lần trừ lô có cuộn (applyStock) ghi cuộn nào bị trừ bao nhiêu
--   (qty < 0, trx_id = dòng inventory_transactions vừa ghi). Khách trả hàng / đảo phiếu xuất / trả NVL cộng về ĐÚNG cuộn
--   gốc (qty > 0, source_move_id = dòng trừ tương ứng); phần không rõ gốc cấp mã mới (qty > 0, source_move_id NULL).
--   Gỡ (chạy tay): DROP TABLE public.inventory_roll_moves;
CREATE TABLE IF NOT EXISTS public.inventory_roll_moves (
  id bigserial PRIMARY KEY,
  trx_id uuid REFERENCES public.inventory_transactions(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  location_id uuid,
  spec_key text NOT NULL,
  lot_code varchar(40) NOT NULL,
  roll_code varchar(60) NOT NULL,
  qty numeric(14,2) NOT NULL CHECK (qty <> 0),            -- < 0 = bị trừ, > 0 = được trả về
  source_move_id bigint REFERENCES public.inventory_roll_moves(id) ON DELETE SET NULL,
  trx_type varchar(20),
  ref_code varchar(50),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inventory_roll_moves_trx ON public.inventory_roll_moves (trx_id);
CREATE INDEX IF NOT EXISTS idx_inventory_roll_moves_source ON public.inventory_roll_moves (source_move_id) WHERE source_move_id IS NOT NULL;
-- ---------------------------------------------------------------------
-- 39) NVL XUẤT NGAY KHI YÊU CẦU (2026-11-25): lệnh mới (nvl_strict = TRUE) xuất + trừ tồn NVL ngay khi "Yêu cầu NVL",
--   chưa xuất NVL thì không chạy / không ghi sản lượng, chỉ Hoàn thành khi đã trả hết NVL còn lại. Lệnh cũ = FALSE (giữ nguyên).
--   requested_initial = SL NVL yêu cầu ban đầu (+ bổ sung), không giảm khi trả NVL; NULL với dữ liệu cũ (không backfill).
--   Gỡ (chạy tay): ALTER TABLE public.production_orders DROP COLUMN IF EXISTS nvl_strict;
--       ALTER TABLE public.production_order_materials DROP COLUMN IF EXISTS requested_initial;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS nvl_strict boolean NOT NULL DEFAULT FALSE;
ALTER TABLE public.production_order_materials ADD COLUMN IF NOT EXISTS requested_initial numeric;
-- ---------------------------------------------------------------------
-- 40) requested_initial (định mức NVL) không âm (2026-11-25). Thêm NOT VALID (dòng mới / sửa bị kiểm ngay, dữ liệu cũ
--   không làm migrate lỗi); chỉ VALIDATE khi không còn dòng âm. Chạy lại được.
--   Gỡ (chạy tay): ALTER TABLE public.production_order_materials DROP CONSTRAINT IF EXISTS chk_pom_requested_initial_nonneg;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pom_requested_initial_nonneg') THEN
    ALTER TABLE public.production_order_materials
      ADD CONSTRAINT chk_pom_requested_initial_nonneg CHECK (requested_initial IS NULL OR requested_initial >= 0) NOT VALID;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pom_requested_initial_nonneg' AND NOT convalidated)
     AND NOT EXISTS (SELECT 1 FROM public.production_order_materials WHERE requested_initial < 0) THEN
    ALTER TABLE public.production_order_materials VALIDATE CONSTRAINT chk_pom_requested_initial_nonneg;
  END IF;
END $$;
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 41) CHỐT & ĐÓNG LSX / ĐƠN HÀNG GIAO THIẾU CUỐI THÁNG (2026-12-01) — nền tảng (Đội A).
--   Đơn 100 nhưng thực giao 89–98 là xong (gần đủ, hoặc khách không lấy thêm). Cuối tháng Admin
--   rà danh sách lệnh chưa hoàn thành, duyệt rồi "Đóng" từng lệnh / từng đơn có kiểm soát.
--   Mục này CHỈ dựng chỗ lưu; logic đóng ở đội B (LSX) / C (đơn hàng) / D (báo cáo) / E (UI).
--   Quy ước mã dùng xuyên suốt (backend lưu mã không dấu, nhãn tiếng Việt ở frontend):
--     close_reason : 'du_dung_sai' | 'khach_khong_lay' | 'khac'
--     decision     : 'dong' | 'lam_tiep' | 'cho'          ("chưa xử lý" = KHÔNG CÓ DÒNG)

-- 41.1) LỊCH SỬ CẤU HÌNH: mỗi lần một tham số ở màn Cài đặt ĐỔI THẬT thì ghi 1 dòng, trong cùng
--   transaction với lần lưu (settingsController.save). Gửi lại cùng giá trị thì không ghi
--   (màn Cài đặt gửi cả lô ~18 key mỗi lần Lưu → ghi hết sẽ thành log rác).
--   old_value NULL + was_default = TRUE: trước đó chưa lưu, đang dùng mặc định của DEFS.
--   Gỡ (chạy tay): DROP TABLE public.app_settings_log;
CREATE TABLE IF NOT EXISTS public.app_settings_log (
  id              bigserial PRIMARY KEY,
  key             varchar(100) NOT NULL,
  old_value       jsonb,
  new_value       jsonb NOT NULL,
  was_default     boolean NOT NULL DEFAULT FALSE,
  changed_by      uuid,
  changed_by_name varchar(150),
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_app_settings_log_at ON public.app_settings_log (changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_settings_log_key ON public.app_settings_log (key, changed_at DESC);

-- 41.2) CỜ ĐÓNG THỦ CÔNG cho LỆNH SX và ĐƠN HÀNG. close_reason IS NULL = chưa đóng thủ công
--   (lệnh / đơn tự Hoàn thành theo logic cũ KHÔNG ghi các cột này).
--   Trigger po_status_dates (mục 37) xóa completed_at khi trạng thái rời 'Hoàn thành' nhưng KHÔNG
--   chạm closed_* — việc xóa cờ đóng do API "Hủy hoàn thành" làm (đội B / C).
--   sales_orders.status đã có 'Hoàn thành' trong CHECK sẵn → không phải sửa CHECK.
--   KHÔNG thêm CHECK "closed_at IS NULL ⇔ close_reason IS NULL": dữ liệu cũ sửa tay nhiều, đội B/C tự bảo đảm.
--   Gỡ (chạy tay):
--     ALTER TABLE public.production_orders DROP CONSTRAINT IF EXISTS chk_po_close_reason;
--     ALTER TABLE public.production_orders DROP COLUMN IF EXISTS close_reason, DROP COLUMN IF EXISTS close_note,
--       DROP COLUMN IF EXISTS closed_by, DROP COLUMN IF EXISTS closed_by_name, DROP COLUMN IF EXISTS closed_at;
--     ALTER TABLE public.sales_orders DROP CONSTRAINT IF EXISTS chk_so_close_reason;
--     ALTER TABLE public.sales_orders DROP COLUMN IF EXISTS close_reason, DROP COLUMN IF EXISTS close_note,
--       DROP COLUMN IF EXISTS closed_by, DROP COLUMN IF EXISTS closed_by_name, DROP COLUMN IF EXISTS closed_at,
--       DROP COLUMN IF EXISTS unshipped_amount;
--     ALTER TABLE public.sales_order_items DROP COLUMN IF EXISTS unshipped_qty;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS close_reason   varchar(20);
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS close_note     text;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS closed_by      uuid;
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS closed_by_name varchar(150);
ALTER TABLE public.production_orders ADD COLUMN IF NOT EXISTS closed_at      timestamptz;
ALTER TABLE public.sales_orders      ADD COLUMN IF NOT EXISTS close_reason   varchar(20);
ALTER TABLE public.sales_orders      ADD COLUMN IF NOT EXISTS close_note     text;
ALTER TABLE public.sales_orders      ADD COLUMN IF NOT EXISTS closed_by      uuid;
ALTER TABLE public.sales_orders      ADD COLUMN IF NOT EXISTS closed_by_name varchar(150);
ALTER TABLE public.sales_orders      ADD COLUMN IF NOT EXISTS closed_at      timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_po_close_reason') THEN
    ALTER TABLE public.production_orders ADD CONSTRAINT chk_po_close_reason
      CHECK (close_reason IS NULL OR close_reason IN ('du_dung_sai', 'khach_khong_lay', 'khac'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_so_close_reason') THEN
    ALTER TABLE public.sales_orders ADD CONSTRAINT chk_so_close_reason
      CHECK (close_reason IS NULL OR close_reason IN ('du_dung_sai', 'khach_khong_lay', 'khac'));
  END IF;
END $$;
--   Phần CHƯA GIAO lúc đóng đơn (R6 "giữ nguyên SL đặt; phần chưa giao lưu lại để báo cáo"):
--   SỐ LƯỢNG lưu THEO TỪNG DÒNG — các dòng của một đơn có đơn vị khác nhau (KG / CÁI / CUỘN),
--   cộng lại thành một số tổng là vô nghĩa (quy ước dự án: đơn vị luôn tách). Đơn vị lấy ở
--   sales_order_items.unit. NULL = dòng của đơn chưa đóng.
ALTER TABLE public.sales_order_items ADD COLUMN IF NOT EXISTS unshipped_qty numeric(14,2);
--   TIỀN thì cộng được → 1 cột tổng giá trị phần chưa giao trên đơn, tiện cho đội C/D.
--   Trước VAT, cùng cách tính của money.js. NULL = đơn chưa đóng.
ALTER TABLE public.sales_orders ADD COLUMN IF NOT EXISTS unshipped_amount numeric(16,2);
--   Index phần cho R8 / báo cáo lọc theo kỳ đóng (chỉ lệnh / đơn đã đóng, bảng nhỏ).
CREATE INDEX IF NOT EXISTS idx_po_closed_at ON public.production_orders (closed_at, close_reason)
  WHERE closed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_so_closed_at ON public.sales_orders (closed_at, close_reason)
  WHERE closed_at IS NOT NULL;

-- 41.3) ĐỢT CHỐT CUỐI THÁNG: mỗi tháng 1 đợt; trong đợt, mỗi lệnh có nhiều nhất 1 dòng kết quả duyệt.
--   "Chưa xử lý" = KHÔNG CÓ DÒNG (R5: "Hủy hoàn thành" xoá kết quả duyệt của tháng hiện tại).
--   → N của bộ lọc "Chốt cuối tháng (N)" = số lệnh trong phạm vi không có dòng ở đợt tháng này (LEFT JOIN).
--   Đợt các tháng cũ giữ nguyên làm lịch sử; lệnh duyệt "Làm tiếp"/"Chờ" tháng trước tính lại vào N tháng sau.
--   period_month luôn là ngày 01 của tháng, tính theo giờ VN trên server.
--   Gỡ (chạy tay): DROP TABLE public.production_closing_reviews; DROP TABLE public.production_closing_periods;
CREATE TABLE IF NOT EXISTS public.production_closing_periods (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_month    date NOT NULL UNIQUE CONSTRAINT chk_pcp_month_first_day
                    CHECK (date_trunc('month', period_month)::date = period_month),
  created_by      uuid,
  created_by_name varchar(150),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.production_closing_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id           uuid NOT NULL REFERENCES public.production_closing_periods(id) ON DELETE CASCADE,
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  decision            varchar(20) NOT NULL CHECK (decision IN ('dong', 'lam_tiep', 'cho')),
  reason              text,
  snapshot            jsonb NOT NULL DEFAULT '{}'::jsonb,  -- SL kế hoạch / đã SX / đã giao / NVL còn lúc chốt
  decided_by          uuid,
  decided_by_name     varchar(150),
  decided_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_pcr_period_order UNIQUE (period_id, production_order_id)
);
CREATE INDEX IF NOT EXISTS idx_pcr_order ON public.production_closing_reviews (production_order_id);

-- 41.4) HAO HỤT NVL KHI ĐÓNG LỆNH (R5): còn NVL thì hệ thống sinh sẵn phiếu trả với số gợi ý theo
--   tỉ lệ; người dùng sửa theo số cân thực tế rồi xác nhận (tồn chỉ cộng sau khi xác nhận, vẫn đi qua
--   applyStock như phiếu trả thường). Phần chênh (đề xuất − thực trả) ghi hao hụt CÓ LÝ DO.
--   Chênh trong ngưỡng app_settings.nvl_close_loss_percent → chỉ cần quyền production.close_period;
--   vượt ngưỡng → bắt buộc production.approve_material_loss, lưu kèm người duyệt + thời điểm.
--   Gỡ (chạy tay): DROP TABLE public.production_material_losses;
--     ALTER TABLE public.material_returns DROP COLUMN IF EXISTS closing_production_order_id;
--     ALTER TABLE public.material_return_items DROP COLUMN IF EXISTS suggested_qty;
--   Phiếu trả do luồng "Đóng lệnh" sinh (NULL = phiếu trả thường / dữ liệu cũ).
ALTER TABLE public.material_returns ADD COLUMN IF NOT EXISTS closing_production_order_id uuid
  REFERENCES public.production_orders(id);
--   Số gợi ý theo tỉ lệ lúc sinh phiếu, giữ lại để đối soát với số thực trả (NULL với phiếu thường).
ALTER TABLE public.material_return_items ADD COLUMN IF NOT EXISTS suggested_qty numeric(14,2);
CREATE TABLE IF NOT EXISTS public.production_material_losses (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  return_id           uuid REFERENCES public.material_returns(id) ON DELETE SET NULL,
  product_id          uuid NOT NULL REFERENCES public.products(id),
  unit                varchar(30),
  suggested_qty       numeric(14,2) NOT NULL CHECK (suggested_qty >= 0),  -- số đề xuất theo tỉ lệ
  returned_qty        numeric(14,2) NOT NULL CHECK (returned_qty  >= 0),  -- số thực trả (người dùng cân)
  loss_qty            numeric(14,2) NOT NULL,        -- đề xuất − thực trả (âm = trả nhiều hơn đề xuất)
  loss_percent        numeric(8,4),                  -- loss_qty / suggested_qty × 100; NULL khi đề xuất = 0
  reason              text NOT NULL,                 -- lý do hao hụt, bắt buộc
  threshold_percent   numeric(8,4),                  -- ngưỡng cấu hình lúc ghi (vết lịch sử)
  requires_approval   boolean NOT NULL DEFAULT FALSE,
  approved_by         uuid,
  approved_by_name    varchar(150),
  approved_at         timestamptz,
  created_by          uuid,
  created_by_name     varchar(150),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_pml_approved CHECK (NOT requires_approval OR approved_by IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_pml_order  ON public.production_material_losses (production_order_id);
CREATE INDEX IF NOT EXISTS idx_pml_return ON public.production_material_losses (return_id);
--   Đơn vị viết hoa như mọi bảng khác (mục 33). Hàm đã NULLIF nên unit NULL vẫn an toàn.
DROP TRIGGER IF EXISTS unit_upper ON public.production_material_losses;
CREATE TRIGGER unit_upper BEFORE INSERT OR UPDATE OF unit ON public.production_material_losses
  FOR EACH ROW EXECUTE FUNCTION public.trg_unit_upper();
-- ---------------------------------------------------------------------
-- 42) LỊCH SỬ ĐÓNG / "HỦY HOÀN THÀNH" ĐƠN HÀNG (R6, tiêu chí 9 — Đội C)
--   Đóng đơn giao thiếu xoá cờ đóng khi "Hủy hoàn thành", nên phải có vết riêng để tra cứu.
--   KHÔNG ghi vào sales_orders.note (trường người dùng nhập + in ra phiếu, họ sửa/xoá được).
--   unshipped_snapshot: số chốt TỪNG DÒNG lúc đóng (đơn vị theo sales_order_items.unit) — tra được
--     kể cả sau khi đơn đã mở lại và unshipped_qty đã về NULL.
--   Luồng đóng đơn KHÔNG phát sinh giao dịch kho nào (tiêu chí 14) → bảng này chỉ là log.
--   Gỡ (chạy tay): DROP TABLE public.sales_order_close_log;
CREATE TABLE IF NOT EXISTS public.sales_order_close_log (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id     uuid NOT NULL REFERENCES public.sales_orders(id) ON DELETE CASCADE,
  action             varchar(10) NOT NULL CHECK (action IN ('close', 'reopen')),
  close_reason       varchar(20),                   -- lý do lúc đóng; với 'reopen' = lý do của lần đóng bị huỷ
  note               text,
  unshipped_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  acted_by           uuid,
  acted_by_name      varchar(150),
  acted_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_socl_order ON public.sales_order_close_log (sales_order_id, acted_at DESC);
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 43) BẮT ĐỔI MẬT KHẨU LẦN ĐẦU (S1-26)
--   Tài khoản admin do ensureSeedAdmin tự tạo dùng mật khẩu mặc định nằm trong mã nguồn public,
--   nên phải bắt đổi ngay lần đăng nhập đầu. Chốt chặn ở requireAuth (backend), không chỉ ẩn UI.
--   TRUE = chưa đổi, mọi API nghiệp vụ trả 403 PASSWORD_CHANGE_REQUIRED cho tới khi đổi xong.
--   Mặc định FALSE → dữ liệu cũ KHÔNG ai bị chặn ngoài ý muốn.
--   Chỉ áp cho admin tự tạo; tài khoản do admin tạo cho nhân viên không bị bắt đổi (đã chốt 2026-12-02).
--   Gỡ (chạy tay): ALTER TABLE public.users DROP COLUMN IF EXISTS must_change_password;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT FALSE;
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 44) NGOẠI LỆ CẮT THIẾU CUỘN (Q4 / S1-24 — chủ dự án chốt 2026-12-03: CHO PHÉP, GHI NGOẠI LỆ)
--   Công đoạn Cắt trước đây bị "TẠM BỎ CHẶN": kho BTP chỉ có 300 kg cuộn mà nhập 500 kg bao bì thì
--   hệ thống vẫn nhập đủ 500 kg và chỉ trừ 300 kg — 200 kg thành phẩm sinh ra từ không khí, tồn kho
--   và giá thành đều lệch. Vết duy nhất là console.warn, MẤT khi khởi động lại máy chủ.
--   Chốt: vẫn cho cắt (xưởng phải chạy được: sai số cân, cuộn nhập sau...), nhưng mỗi lần phải để
--   lại vết tra được: cần bao nhiêu / có bao nhiêu / thiếu bao nhiêu, lệnh nào, ai làm, lúc nào.
--   Ghi trong CÙNG transaction với lần nhập kho → nhập kho rollback thì không để lại vết rác.
--   Gỡ (chạy tay): DROP TABLE public.production_cut_exceptions;
CREATE TABLE IF NOT EXISTS public.production_cut_exceptions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  task_id             uuid REFERENCES public.production_tasks(id) ON DELETE SET NULL,
  roll_product_id     uuid NOT NULL REFERENCES public.products(id),   -- cuộn đáng ra phải trừ
  output_product_id   uuid REFERENCES public.products(id),            -- bao bì nhập ra
  spec_key            varchar(200),                                   -- thông số đang cắt (khớp 100%)
  specs               jsonb NOT NULL DEFAULT '{}'::jsonb,
  unit                varchar(30),
  required_qty        numeric(14,2) NOT NULL CHECK (required_qty  >= 0), -- cần để cắt
  available_qty       numeric(14,2) NOT NULL CHECK (available_qty >= 0), -- cuộn thực có ở BTP
  shortage_qty        numeric(14,2) NOT NULL CHECK (shortage_qty  >  0), -- cần − có (chỉ ghi khi > 0)
  created_by          uuid,
  created_by_name     varchar(150),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pce_order ON public.production_cut_exceptions (production_order_id);
CREATE INDEX IF NOT EXISTS idx_pce_date  ON public.production_cut_exceptions (created_at DESC);
--   Đơn vị viết hoa như mọi bảng khác (mục 33).
DROP TRIGGER IF EXISTS unit_upper ON public.production_cut_exceptions;
CREATE TRIGGER unit_upper BEFORE INSERT OR UPDATE OF unit ON public.production_cut_exceptions
  FOR EACH ROW EXECUTE FUNCTION public.trg_unit_upper();
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 45) NHẬT KÝ ĐÓNG / HỦY ĐÓNG LỆNH SẢN XUẤT (Q3 / S1-22 — chủ dự án duyệt 2026-12-04)
--   Trước đây: đóng lệnh ghi 5 cột cờ trên production_orders + 1 dòng production_closing_reviews;
--   HỦY đóng đưa cả 5 cột về NULL và DELETE dòng duyệt → lệnh bị đóng rồi hủy KHÔNG còn dấu vết
--   nào: không biết ai đóng, lúc nào, lý do gì, ai hủy. Mà hủy đóng làm ĐỔI SỐ báo cáo sản lượng
--   của tháng đã chốt (chính API đang trả cảnh báo other_month về việc này).
--   Bảng này CHỈ GHI THÊM: không UPDATE, không DELETE. Mỗi lần đóng/hủy đóng = 1 dòng, ghi trong
--   CÙNG transaction với việc đóng/hủy → việc thành công thì chắc chắn có vết, rollback thì không
--   để lại vết rác.
--   review_snapshot: bản lưu ĐẦY ĐỦ dòng production_closing_reviews ngay TRƯỚC khi nó bị xóa.
--   Lý do giữ DELETE ở bảng duyệt: 5 câu truy vấn màn chốt tháng LEFT JOIN bảng đó để biết
--   "lệnh này đã quyết gì"; giữ lại dòng đã hủy sẽ hiện lệnh đã hủy đóng như vẫn còn quyết định
--   "đóng". Bảng duyệt = trạng thái hiện tại, bảng này = lịch sử. Mỗi bảng một việc (xem D8).
--   Gỡ (chạy tay): DROP TABLE public.production_closing_logs;
CREATE TABLE IF NOT EXISTS public.production_closing_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  order_code          varchar(50),                                    -- chép lại để đọc được cả khi lệnh bị xóa mềm
  action              varchar(20) NOT NULL
                        CHECK (action IN ('dong', 'huy_dong')),
  close_reason        varchar(30),                                    -- lý do đóng (dòng huy_dong: lý do của lần đóng bị hủy)
  close_note          text,
  status_before       varchar(30),
  status_after        varchar(30),
  closed_at_before    timestamptz,                                    -- dòng huy_dong: lệnh đã đóng lúc nào
  closed_by_name_before varchar(150),                                 -- dòng huy_dong: AI đã đóng (5 cột cờ sắp NULL)
  affected_month      varchar(7),                                     -- tháng báo cáo bị ảnh hưởng, YYYY-MM
  review_snapshot     jsonb NOT NULL DEFAULT '{}'::jsonb, -- bản lưu dòng duyệt trước khi xóa
  created_by          uuid,
  created_by_name     varchar(150),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pcl_order ON public.production_closing_logs (production_order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pcl_date  ON public.production_closing_logs (created_at DESC);
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 46) BÙ 4 CỘT CHO NHẬT KÝ ĐÓNG ĐƠN HÀNG (chủ dự án chốt 2026-12-05 — xem D9)
--   Bảng sales_order_close_log (mục 42) đã ghi mỗi lần đóng / "hủy hoàn thành" đơn, trong cùng
--   transaction. Nhưng dòng 'reopen' chỉ giữ LÝ DO của lần đóng bị hủy, KHÔNG giữ AI đã đóng và
--   ĐÓNG LÚC NÀO — mà reopen đưa closed_by_name / closed_at trên sales_orders về NULL, nên hai
--   thông tin đó mất hẳn. Đúng thứ cần nhất khi tra. Bù 4 cột cho bằng production_closing_logs.
--   TẤT CẢ cho NULL: dữ liệu cũ trên PRD không có 4 giá trị này, migration phải chịu được (luật 12).
--   KHÔNG có affected_month: đã dò 2026-12-05, hủy hoàn thành đơn KHÔNG đổi số báo cáo tháng nào
--     (báo cáo đơn lọc theo so.order_date, không đọc closed_at; unshipped_amount không báo cáo nào
--     đọc; mọi chỗ đếm status='Hoàn thành' đều trên production_orders). Lý lẽ đầy đủ ở plan §4.
--   Gỡ (chạy tay): ALTER TABLE public.sales_order_close_log
--     DROP COLUMN closed_at_before, DROP COLUMN closed_by_name_before,
--     DROP COLUMN status_before, DROP COLUMN status_after;
ALTER TABLE public.sales_order_close_log
  ADD COLUMN IF NOT EXISTS closed_at_before      timestamptz,   -- dòng reopen: đơn đã đóng lúc nào
  ADD COLUMN IF NOT EXISTS closed_by_name_before varchar(150),  -- dòng reopen: AI đã đóng
  ADD COLUMN IF NOT EXISTS status_before         varchar(30),
  ADD COLUMN IF NOT EXISTS status_after          varchar(30);
-- ---------------------------------------------------------------------
-- 47) BỎ 15 INDEX TRÙNG (P2-01 — chủ dự án duyệt 2026-12-08; audit 08 §2)
--   14 nhóm: mỗi bản thừa GIỐNG HỆT bản giữ (cùng bảng, cùng MỘT cột, btree, không WHERE, không
--   UNIQUE) → bỏ không đổi kết quả truy vấn nào; mỗi lần ghi bớt cập nhật một index vô ích.
--   Dòng CREATE của bản thừa ở schema nền và ở mục 8 đã thay bằng ghi chú — nếu để nguyên, mục 8
--   (CREATE IF NOT EXISTS) sẽ DỰNG LẠI chúng mỗi lần deploy rồi mục này lại xóa: vô ích, khóa bảng.
--   THỨ TỰ: CREATE bản giữ TRƯỚC, rồi mới DROP bản thừa — phòng DB dựng từ lịch sử khác mà THIẾU
--   bản giữ: xóa mù bản thừa sẽ làm bảng mất hẳn index trên cột đó. Chạy lại nhiều lần vẫn đúng.
--   DROP INDEX khóa bảng chốc lát; các bảng vài nghìn dòng → mili giây.
--   Gỡ (rollback): CREATE INDEX IF NOT EXISTS lại bản thừa theo đúng cặp bảng/cột dưới đây.
CREATE INDEX IF NOT EXISTS idx_bl_bom        ON public.bom_lines (bom_id);
DROP INDEX IF EXISTS public.idx_bomlines_bom;
CREATE INDEX IF NOT EXISTS idx_dni_dn        ON public.delivery_note_items (delivery_note_id);
DROP INDEX IF EXISTS public.idx_dni_note;
DROP INDEX IF EXISTS public.idx_dni_delivery_note;
CREATE INDEX IF NOT EXISTS idx_dn_so         ON public.delivery_notes (sales_order_id);
DROP INDEX IF EXISTS public.idx_dn_sales_order;
CREATE INDEX IF NOT EXISTS idx_ist_product   ON public.inventory_stock (product_id);
DROP INDEX IF EXISTS public.idx_stock_product;
CREATE INDEX IF NOT EXISTS idx_ist_location  ON public.inventory_stock (location_id);
DROP INDEX IF EXISTS public.idx_stock_location;
CREATE INDEX IF NOT EXISTS idx_itx_product   ON public.inventory_transactions (product_id);
DROP INDEX IF EXISTS public.idx_trx_product;
CREATE INDEX IF NOT EXISTS idx_itx_ref       ON public.inventory_transactions (ref_code);
DROP INDEX IF EXISTS public.idx_trx_ref_code;
CREATE INDEX IF NOT EXISTS idx_obsl_slip     ON public.outbound_slip_lines (slip_id);
DROP INDEX IF EXISTS public.idx_osl_slip;
CREATE INDEX IF NOT EXISTS idx_obs_po        ON public.outbound_slips (prod_order_id);
DROP INDEX IF EXISTS public.idx_os_prod_order;
CREATE INDEX IF NOT EXISTS idx_pom_po        ON public.production_order_materials (production_order_id);
DROP INDEX IF EXISTS public.idx_pom_production_order;
CREATE INDEX IF NOT EXISTS idx_pom_mat       ON public.production_order_materials (material_id);
DROP INDEX IF EXISTS public.idx_pom_material;
CREATE INDEX IF NOT EXISTS idx_po_soi        ON public.production_orders (sales_order_item_id);
DROP INDEX IF EXISTS public.idx_po_sales_order_item;
CREATE INDEX IF NOT EXISTS idx_po_so         ON public.production_orders (sales_order_id);
DROP INDEX IF EXISTS public.idx_po_sales_order;
CREATE INDEX IF NOT EXISTS idx_soi_order     ON public.sales_order_items (sales_order_id);
DROP INDEX IF EXISTS public.idx_soi_sales_order;
-- ---------------------------------------------------------------------
-- 48) INDEX NGÀY CHO LỊCH SỬ KHO (P2-03 + phần còn lại của P2-02 — 2026-12-08)
--   Màn lịch sử kho lọc theo ngày và xếp ORDER BY created_at DESC trên inventory_transactions —
--   bảng lớn nhanh nhất. Điều kiện lọc đã đổi sang DẠNG KHOẢNG (core/lib/dates.js: vnDayStart /
--   vnDayEnd) nên giờ mới dùng được index này; cách cũ ép kiểu cột nên index nào cũng vô dụng.
--   (Phần index production_tasks(task_code) của P2-02 ĐÃ BỎ — không làm barcode, xem D16.)
--   Gỡ: DROP INDEX IF EXISTS public.idx_itx_created_at;
CREATE INDEX IF NOT EXISTS idx_itx_created_at ON public.inventory_transactions (created_at DESC);
-- ---------------------------------------------------------------------
-- 49) GIỮ THÔNG TIN CÔNG TY CỦA CSDL ĐANG CHẠY khi bỏ giá trị gõ cứng khỏi code (P2-10 — 2026-12-08)
--   Trước P2-10, thông tin công ty in trên phiếu có MẶC ĐỊNH gõ cứng trong core/lib/settings.js. Nay mặc
--   định là RỖNG (lõi không biết khách là ai). CSDL chưa từng lưu các ô này ở "Cài đặt hệ thống" mà vẫn
--   dựa vào mặc định cũ thì phiếu in sẽ MẤT tên công ty → chép giá trị cũ vào app_settings:
--     • CHỈ khi CSDL đã có dữ liệu nghiệp vụ (đơn hàng / lệnh SX) — CSDL mới của khách khác KHÔNG nhận;
--     • KHÔNG ghi đè giá trị admin đã sửa (ON CONFLICT DO NOTHING).
--   Đây là DỮ LIỆU RIÊNG của khách hiện tại, cố ý để ở migration (không ở backend/src). Chạy lại vô hại.
--   Gỡ: không cần — xóa dòng ở app_settings thì quay về mặc định rỗng.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sales_orders) OR EXISTS (SELECT 1 FROM public.production_orders) THEN
    INSERT INTO public.app_settings (key, value) VALUES
      ('company_name',    to_jsonb('CÔNG TY TNHH THƯƠNG MẠI SẢN XUẤT XNK BAO BÌ NGỌC AN THƯ'::text)),
      ('company_tax',     to_jsonb('0318115683'::text)),
      ('company_address', to_jsonb('119/1 Đường Đỗ Mười,Tổ 4,Khu Phố 1, Phường Thới An, Thành phố Hồ Chí Minh, Việt Nam'::text)),
      ('company_phone',   to_jsonb('035 909 2252 - 0911115986'::text)),
      ('company_bank',    to_jsonb('938381486  Ngân Hàng TMCP Quân Đội (MB Bank) - CN Phú Nhuận'::text)),
      ('company_email',   to_jsonb('baobingocanthu1991@gmail.com'::text))
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
-- ---------------------------------------------------------------------
